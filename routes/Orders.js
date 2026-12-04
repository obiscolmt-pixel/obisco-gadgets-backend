import express from 'express'
import Order from '../models/Order.js'
import sendEmail from '../utils/SendEmail.js'
import Product from '../models/Product.js'
import UsedReference from '../models/UsedReference.js'
import { deductFromWallet, refundToWallet } from './wallet.js'
import { getUserId, requireUser, requireAdmin } from '../utils/auth.js'

const router = express.Router()

// Escape text before putting it into HTML emails
const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

const isObjectId = (v) => /^[a-f\d]{24}$/i.test(String(v || ''))

// Prices always come from the database, never from the browser
const priceItems = async (rawItems) => {
  if (!Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > 50) {
    throw new Error('Your cart is empty')
  }
  const items = []
  let subtotal = 0
  for (const raw of rawItems) {
    const quantity = Number(raw?.quantity)
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) {
      throw new Error('Invalid item quantity')
    }
    const pid = raw.productId || raw._id || raw.id
    let product = isObjectId(pid) ? await Product.findById(pid) : null
    if (!product && raw.name) product = await Product.findOne({ name: raw.name })
    const price = Number(product?.amount ?? product?.price)
    if (!product || !Number.isFinite(price) || price <= 0) {
      throw new Error(`"${raw?.name || 'An item'}" is no longer available`)
    }
    subtotal += price * quantity
    items.push({ ...raw, name: product.name ?? raw.name, amount: price, quantity })
  }
  return { items, subtotal }
}

// Confirm with Paystack that this exact amount was paid
const verifyPaystack = async (reference, amount) => {
  const r = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
    headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` },
  })
  const data = await r.json()
  const d = data?.data
  if (d?.status !== 'success') throw new Error('Payment not confirmed')
  if (d.amount !== Math.round(amount * 100)) throw new Error('Payment amount does not match your order total')
}

const statusMessages = {
  confirmed: {
    emoji: '✅',
    subject: '✅ Your Order Has Been Confirmed — OBISCO Store',
    title: 'Order Confirmed!',
    message: 'Great news! Your payment has been verified and your order is now confirmed. We are preparing your items for shipment.',
    color: '#f97316',
  },
  shipped: {
    emoji: '📦',
    subject: '📦 Your Order Has Been Shipped — OBISCO Store',
    title: 'Order Shipped!',
    message: 'Your order is on its way! Our delivery team has picked up your package and it is heading to you.',
    color: '#8b5cf6',
  },
  out_for_delivery: {
    emoji: '🚚',
    subject: '🚚 Your Order Is Out For Delivery — OBISCO Store',
    title: 'Out For Delivery!',
    message: 'Exciting news! Your order is out for delivery today. Please make sure someone is available to receive it.',
    color: '#3b82f6',
  },
  delivered: {
    emoji: '🎉',
    subject: '🎉 Your Order Has Been Delivered — OBISCO Store',
    title: 'Order Delivered!',
    message: 'Your order has been successfully delivered! We hope you love your purchase. Thank you for shopping with OBISCO Store.',
    color: '#10b981',
  },
}

// @route POST /api/orders — place an order

router.post('/', async (req, res) => {
  const { delivery, promoCode, paymentMethod } = req.body
  const userId = getUserId(req) // from the login token, never from the request body

  try {
    if (!delivery || typeof delivery !== 'object' || !delivery.fullName || !delivery.phone || !delivery.address) {
      return res.status(400).json({ message: 'Delivery details are incomplete' })
    }

    // 1. Price the cart from the database
    let priced
    try {
      priced = await priceItems(req.body.items)
    } catch (e) {
      return res.status(400).json({ message: e.message })
    }
    const items = priced.items
    const discount = Math.min(Math.max(0, Number(req.body.discount) || 0), priced.subtotal)
    const minTotal = priced.subtotal - discount
    const totalAmount = Number(req.body.totalAmount)
    if (!Number.isFinite(totalAmount) || totalAmount < minTotal) {
      return res.status(400).json({ message: 'Prices have changed. Please refresh and try again.' })
    }

    // 2. Take payment BEFORE creating the order
    let walletCharged = 0
    let claimedRef = null

    if (paymentMethod === 'wallet') {
      if (!userId) {
        return res.status(401).json({ message: 'You must be logged in to pay with wallet' })
      }
      try {
        await deductFromWallet(userId, totalAmount, `Order payment — ${items.length} item(s)`, `ORDER_${Date.now()}`)
        walletCharged = totalAmount
      } catch (walletErr) {
        return res.status(400).json({ message: walletErr.message })
      }
    } else {
      const ref = String(req.body.paystackRef || '')
      if (!ref.startsWith('obisco_')) {
        return res.status(400).json({ message: 'Valid payment reference required' })
      }
      try {
        await verifyPaystack(ref, totalAmount)
      } catch (e) {
        return res.status(400).json({ message: e.message })
      }
      try {
        await UsedReference.create({ reference: `order_${ref}` }) // one payment = one order
      } catch {
        return res.status(409).json({ message: 'This payment has already been used for an order' })
      }
      claimedRef = ref
    }

    // 3. Create the order (undo the payment if this fails)
    let order
    try {
      order = await Order.create({
        user: userId || null,
        items,
        totalAmount,
        delivery,
        promoCode,
        discount,
        paystackRef: claimedRef || '',
        paymentMethod: paymentMethod === 'wallet' ? 'wallet' : 'paystack',
        paymentStatus: 'paid',
      })
    } catch (createErr) {
      if (walletCharged) {
        await refundToWallet(userId, walletCharged, 'Refund — order could not be created', `REFUND_ORDER_${Date.now()}`).catch(() => {})
      }
      if (claimedRef) {
        await UsedReference.deleteOne({ reference: `order_${claimedRef}` }).catch(() => {})
        console.error(`⚠️ CARD PAYMENT WITHOUT ORDER: ${claimedRef} ₦${totalAmount} — check manually`)
      }
      throw createErr
    }


    // Send confirmation email to customer
    if (delivery.email) {
      try {
        await sendEmail({
          to: delivery.email,
          subject: `✅ Order Confirmed — OBISCO Store #${order._id}`,
          html: `
            <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
              <div style="background-color: #f97316; padding: 30px; border-radius: 12px 12px 0 0; text-align: center;">
                <h1 style="color: white; margin: 0; font-size: 28px;">OBISCO Store</h1>
              </div>
              <div style="background-color: #ffffff; padding: 30px; border: 1px solid #e5e7eb; border-top: none;">
                <h2 style="color: #1f2937;">Order Confirmed! ✅</h2>
                <p style="color: #6b7280; font-size: 15px; line-height: 1.6;">
                  Hi <strong>${esc(delivery.fullName)}</strong>, thank you for shopping with OBISCO Store!
                </p>
                <div style="background-color: #fff7ed; border: 1px solid #fed7aa; border-radius: 8px; padding: 16px; margin: 20px 0; text-align: center;">
                  <p style="color: #9ca3af; font-size: 12px; margin: 0 0 4px 0; text-transform: uppercase; letter-spacing: 2px;">Your Order ID</p>
                  <p style="color: #f97316; font-size: 20px; font-weight: 900; margin: 0; word-break: break-all;">${order._id}</p>
                  <p style="color: #9ca3af; font-size: 11px; margin: 8px 0 0 0;">Save this ID to track your order</p>
                </div>
                <p style="color: #374151; font-size: 14px; font-weight: bold; margin-bottom: 8px;">Items Ordered:</p>
                <table style="width: 100%; border-collapse: collapse;">
                  ${items.map(item => `
                    <tr style="border-bottom: 1px solid #f3f4f6;">
                      <td style="padding: 10px 0;">
                        <p style="color: #1f2937; font-size: 14px; font-weight: bold; margin: 0;">${esc(item.name)}</p>
                        <p style="color: #9ca3af; font-size: 12px; margin: 2px 0;">${esc(item.category)} ${item.color ? `— ${esc(item.color)}` : ''}</p>
                      </td>
                      <td style="padding: 10px 0; text-align: right;">
                        <p style="color: #6b7280; font-size: 13px; margin: 0;">x${item.quantity}</p>
                        <p style="color: #f97316; font-size: 14px; font-weight: bold; margin: 0;">₦${(item.amount * item.quantity).toLocaleString()}</p>
                      </td>
                    </tr>
                  `).join('')}
                </table>
                <div style="display: flex; justify-content: space-between; margin-top: 16px; padding-top: 16px; border-top: 2px solid #f3f4f6;">
                  <p style="color: #1f2937; font-weight: bold; font-size: 16px; margin: 0;">Total</p>
                  <p style="color: #f97316; font-weight: 900; font-size: 18px; margin: 0;">₦${totalAmount.toLocaleString()}</p>
                </div>
                <div style="background-color: #f9fafb; border-radius: 8px; padding: 16px; margin: 20px 0;">
                  <p style="color: #374151; font-size: 13px; font-weight: bold; margin: 0 0 8px 0;">📍 Delivery Address</p>
                  <p style="color: #6b7280; font-size: 13px; margin: 2px 0;">${esc(delivery.fullName)}</p>
                  <p style="color: #6b7280; font-size: 13px; margin: 2px 0;">${esc(delivery.phone)}</p>
                  <p style="color: #6b7280; font-size: 13px; margin: 2px 0;">${esc(delivery.address)}, ${esc(delivery.city)}, ${esc(delivery.state)}</p>
                </div>
                <div style="text-align: center; margin: 24px 0;">
                  <a href="https://obisco.store" style="background-color: #f97316; color: white; padding: 14px 32px; border-radius: 50px; text-decoration: none; font-weight: bold; font-size: 15px;">
                    Track My Order
                  </a>
                </div>
              </div>
              <div style="background-color: #111827; padding: 20px; border-radius: 0 0 12px 12px; text-align: center;">
                <p style="color: #9ca3af; font-size: 12px; margin: 0;">© 2025 OBISCO Store • Lagos, Nigeria</p>
                <p style="color: #6b7280; font-size: 11px; margin: 6px 0 0 0;">WhatsApp: +234 814 567 4093</p>
              </div>
            </div>
          `,
        })
        console.log('✅ Confirmation email sent to:', delivery.email)
      } catch (emailErr) {
        console.log('⚠️ Email failed but order was saved:', emailErr.message)
      }
    }

    // Notify admin of new order
    try {
      await sendEmail({
        to: 'obiscolmt@gmail.com',
        subject: `🛍️ New Order — ₦${totalAmount.toLocaleString()} — OBISCO Store`,
        html: `
          <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
            <div style="background-color: #111827; padding: 20px; border-radius: 12px 12px 0 0; text-align: center;">
              <h1 style="color: #f97316; margin: 0; font-size: 24px;">🛍️ New Order Received!</h1>
            </div>
            <div style="background-color: #ffffff; padding: 24px; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 12px 12px;">
              <div style="background-color: #fff7ed; border: 1px solid #fed7aa; border-radius: 8px; padding: 16px; margin-bottom: 20px; text-align: center;">
                <p style="color: #9ca3af; font-size: 12px; margin: 0 0 4px 0; text-transform: uppercase;">Total Amount</p>
                <p style="color: #f97316; font-size: 28px; font-weight: 900; margin: 0;">₦${totalAmount.toLocaleString()}</p>
              </div>
              <div style="background-color: #f9fafb; border-radius: 8px; padding: 12px; margin-bottom: 16px;">
                <p style="color: #1f2937; font-size: 14px; margin: 2px 0;"><strong>Name:</strong> ${esc(delivery.fullName)}</p>
                <p style="color: #1f2937; font-size: 14px; margin: 2px 0;"><strong>Phone:</strong> ${esc(delivery.phone)}</p>
                <p style="color: #1f2937; font-size: 14px; margin: 2px 0;"><strong>Email:</strong> ${esc(delivery.email) || 'Not provided'}</p>
                <p style="color: #1f2937; font-size: 14px; margin: 2px 0;"><strong>Address:</strong> ${esc(delivery.address)}, ${esc(delivery.city)}, ${esc(delivery.state)}</p>
              </div>
              <table style="width: 100%; border-collapse: collapse; margin-bottom: 16px;">
                ${items.map(item => `
                  <tr style="border-bottom: 1px solid #f3f4f6;">
                    <td style="padding: 8px 0;">
                      <p style="color: #1f2937; font-size: 13px; font-weight: bold; margin: 0;">${esc(item.name)}</p>
                      <p style="color: #9ca3af; font-size: 12px; margin: 0;">${esc(item.category)}</p>
                    </td>
                    <td style="padding: 8px 0; text-align: right;">
                      <p style="color: #6b7280; font-size: 13px; margin: 0;">x${item.quantity}</p>
                      <p style="color: #f97316; font-size: 13px; font-weight: bold; margin: 0;">₦${(item.amount * item.quantity).toLocaleString()}</p>
                    </td>
                  </tr>
                `).join('')}
              </table>
              <div style="background-color: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 12px; text-align: center;">
                <p style="color: #15803d; font-size: 13px; margin: 0;">
                  ⚡ Login to Admin Dashboard to update order status
                </p>
              </div>
            </div>
          </div>
        `,
      })
      console.log('✅ Admin notified of new order')
    } catch (adminEmailErr) {
      console.log('⚠️ Admin notification failed:', adminEmailErr.message)
    }

    res.status(201).json({
      message: 'Order placed successfully!',
      orderId: order._id,
      order,
    })
  } catch (err) {
    console.log('❌ Order error:', err.message)
    res.status(500).json({ message: 'Server error', error: err.message })
  }
})

// @route GET /api/orders — get all orders (admin)
router.get('/', requireAdmin, async (req, res) => {
  try {
    const orders = await Order.find().sort({ createdAt: -1 })
    res.json(orders)
  } catch (err) {
    res.status(500).json({ message: 'Server error', error: err.message })
  }
})

// @route GET /api/orders/user/:userId
router.get('/user/:userId', requireUser, async (req, res) => {
  try {
    if (String(req.userId) !== String(req.params.userId)) {
      return res.status(403).json({ message: 'Not allowed' })
    }
    const orders = await Order.find({ user: req.params.userId }).sort({ createdAt: -1 })
    res.json(orders)
  } catch (err) {
    res.status(500).json({ message: 'Server error', error: err.message })
  }
})

// @route GET /api/orders/:id — track single order
router.get('/:id', async (req, res) => {
  try {
    const order = await Order.findById(req.params.id)
    if (!order) {
      return res.status(404).json({ message: 'Order not found. Please check your Order ID.' })
    }
    res.json(order)
  } catch (err) {
    res.status(404).json({ message: 'Order not found. Please check your Order ID.' })
  }
})

// @route PUT /api/orders/:id — update order status (admin)
router.put('/:id', requireAdmin, async (req, res) => {
  const { status, paymentStatus } = req.body

  try {
    const order = await Order.findById(req.params.id)
    if (!order) {
      return res.status(404).json({ message: 'Order not found' })
    }

    if (status !== undefined) order.status = status
    if (paymentStatus !== undefined) order.paymentStatus = paymentStatus
    await order.save()

    // Send status update email to customer
    if (order.delivery?.email) {
      const statusInfo = statusMessages[status]
      if (statusInfo) {
        try {
          await sendEmail({
            to: order.delivery.email,
            subject: statusInfo.subject,
            html: `
              <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
                <div style="background-color: ${statusInfo.color}; padding: 30px; border-radius: 12px 12px 0 0; text-align: center;">
                  <h1 style="color: white; margin: 0; font-size: 28px;">OBISCO Store</h1>
                </div>
                <div style="background-color: #ffffff; padding: 30px; border: 1px solid #e5e7eb; border-top: none;">
                  <div style="text-align: center; margin-bottom: 20px;">
                    <p style="font-size: 60px; margin: 0;">${statusInfo.emoji}</p>
                    <h2 style="color: #1f2937; font-size: 24px; margin: 10px 0;">${statusInfo.title}</h2>
                  </div>
                  <p style="color: #6b7280; font-size: 15px; line-height: 1.6;">Hi <strong>${esc(order.delivery.fullName)}</strong>,</p>
                  <p style="color: #6b7280; font-size: 15px; line-height: 1.6;">${statusInfo.message}</p>
                  <div style="background-color: #f9fafb; border: 1px solid #e5e7eb; border-radius: 8px; padding: 16px; margin: 20px 0;">
                    <p style="color: #9ca3af; font-size: 12px; margin: 0 0 4px 0; text-transform: uppercase; letter-spacing: 2px;">Order ID</p>
                    <p style="color: #1f2937; font-size: 16px; font-weight: 900; margin: 0; word-break: break-all;">${order._id}</p>
                  </div>
                  <table style="width: 100%; border-collapse: collapse;">
                    ${order.items.map(item => `
                      <tr style="border-bottom: 1px solid #f3f4f6;">
                        <td style="padding: 10px 0;">
                          <p style="color: #1f2937; font-size: 14px; font-weight: bold; margin: 0;">${esc(item.name)}</p>
                          <p style="color: #9ca3af; font-size: 12px; margin: 2px 0;">${esc(item.category)}</p>
                        </td>
                        <td style="padding: 10px 0; text-align: right;">
                          <p style="color: #6b7280; font-size: 13px; margin: 0;">x${item.quantity}</p>
                          <p style="color: #f97316; font-size: 14px; font-weight: bold; margin: 0;">₦${(item.amount * item.quantity).toLocaleString()}</p>
                        </td>
                      </tr>
                    `).join('')}
                  </table>
                  <div style="display: flex; justify-content: space-between; margin-top: 16px; padding-top: 16px; border-top: 2px solid #f3f4f6;">
                    <p style="color: #1f2937; font-weight: bold; font-size: 16px; margin: 0;">Total</p>
                    <p style="color: #f97316; font-weight: 900; font-size: 18px; margin: 0;">₦${order.totalAmount.toLocaleString()}</p>
                  </div>
                  ${status === 'delivered' ? `
                  <div style="background-color: #fff7ed; border: 1px solid #fed7aa; border-radius: 8px; padding: 16px; margin: 20px 0; text-align: center;">
                    <p style="color: #c2410c; font-size: 14px; font-weight: bold; margin: 0 0 8px 0;">💬 How was your experience?</p>
                    <p style="color: #6b7280; font-size: 13px; margin: 0 0 12px 0;">We would love to hear from you!</p>
                    <a href="https://wa.me/message/MZYPNJ5JS22EE1" style="background-color: #25d366; color: white; padding: 10px 24px; border-radius: 50px; text-decoration: none; font-weight: bold; font-size: 13px;">
                      Leave a Review 💬
                    </a>
                  </div>
                  ` : ''}
                  <div style="text-align: center; margin: 24px 0;">
                    <a href="https://obisco.store" style="background-color: ${statusInfo.color}; color: white; padding: 14px 32px; border-radius: 50px; text-decoration: none; font-weight: bold; font-size: 15px;">
                      Track My Order
                    </a>
                  </div>
                </div>
                <div style="background-color: #111827; padding: 20px; border-radius: 0 0 12px 12px; text-align: center;">
                  <p style="color: #9ca3af; font-size: 12px; margin: 0;">© 2025 OBISCO Store • Lagos, Nigeria</p>
                  <p style="color: #6b7280; font-size: 11px; margin: 6px 0 0 0;">WhatsApp: +234 814 567 4093</p>
                </div>
              </div>
            `,
          })
          console.log(`✅ Status email sent for ${status} to:`, order.delivery.email)
        } catch (emailErr) {
          console.log('⚠️ Status email failed:', emailErr.message)
        }
      }
    }

    res.json({ message: 'Order updated successfully!', order })
  } catch (err) {
    console.log('❌ Update error:', err.message)
    res.status(500).json({ message: 'Server error', error: err.message })
  }
})

export default router