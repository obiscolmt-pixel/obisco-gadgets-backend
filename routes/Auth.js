import express from 'express'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import User from '../models/User.js'
import crypto from 'crypto'
import sendEmail from '../utils/SendEmail.js'
import { requireAdmin } from '../utils/auth.js'

const router = express.Router()

const generateToken = (id) => {
  return jwt.sign({ id }, process.env.JWT_SECRET, { expiresIn: '7d' })
}

// Helper to notify admin of new signup
const notifyAdmin = async (fullName, email, phone, method) => {
  try {
    await sendEmail({
      to: 'obiscolmt@gmail.com',
      subject: `👤 New Customer Signup — OBISCO Store`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
          <div style="background-color: #111827; padding: 20px; border-radius: 12px 12px 0 0; text-align: center;">
            <h1 style="color: #f97316; margin: 0; font-size: 24px;">👤 New Customer!</h1>
          </div>
          <div style="background-color: #ffffff; padding: 24px; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 12px 12px;">
            <div style="background-color: #fff7ed; border: 1px solid #fed7aa; border-radius: 8px; padding: 16px; margin-bottom: 20px; text-align: center;">
              <p style="color: #9ca3af; font-size: 12px; margin: 0 0 4px 0; text-transform: uppercase;">New Registration</p>
              <p style="color: #f97316; font-size: 22px; font-weight: 900; margin: 0;">${fullName}</p>
            </div>
            <div style="background-color: #f9fafb; border-radius: 8px; padding: 16px;">
              <p style="color: #1f2937; font-size: 14px; margin: 4px 0;"><strong>📛 Name:</strong> ${fullName}</p>
              <p style="color: #1f2937; font-size: 14px; margin: 4px 0;"><strong>📧 Email:</strong> ${email}</p>
              <p style="color: #1f2937; font-size: 14px; margin: 4px 0;"><strong>📱 Phone:</strong> ${phone || 'Not provided'}</p>
              <p style="color: #1f2937; font-size: 14px; margin: 4px 0;"><strong>🔑 Method:</strong> ${method}</p>
              <p style="color: #1f2937; font-size: 14px; margin: 4px 0;"><strong>📅 Joined:</strong> ${new Date().toLocaleDateString('en-NG', { day: 'numeric', month: 'long', year: 'numeric' })}</p>
            </div>
          </div>
        </div>
      `,
    })
    console.log('✅ Admin notified of new signup')
  } catch (err) {
    console.log('⚠️ Admin signup notification failed:', err.message)
  }
}

// @route POST /api/auth/register
router.post('/register', async (req, res) => {
  const { fullName, email, phone, password } = req.body

  try {
    const existingUser = await User.findOne({ email })
    if (existingUser) {
      return res.status(400).json({ message: 'Email already registered' })
    }

    const hashedPassword = await bcrypt.hash(password, 10)
    const user = await User.create({
      fullName,
      email,
      phone,
      password: hashedPassword,
    })

    // Send welcome email to customer
    try {
      await sendEmail({
        to: email,
        subject: '🎉 Welcome to OBISCO Store!',
        html: `
          <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
            <div style="background-color: #f97316; padding: 30px; border-radius: 12px 12px 0 0; text-align: center;">
              <h1 style="color: white; margin: 0; font-size: 28px;">OBISCO Store</h1>
            </div>
            <div style="background-color: #ffffff; padding: 30px; border: 1px solid #e5e7eb; border-top: none;">
              <h2 style="color: #1f2937;">Welcome, ${fullName}! 🎉</h2>
              <p style="color: #6b7280; font-size: 15px; line-height: 1.6;">
                Thank you for creating an account with <strong>OBISCO Store</strong>. We're excited to have you on board!
              </p>
              <p style="color: #6b7280; font-size: 15px; line-height: 1.6;">
                You can now browse our latest gadgets, fashion and lifestyle products, add items to your cart, and enjoy fast delivery across Nigeria.
              </p>
              <div style="background-color: #fff7ed; border: 1px solid #fed7aa; border-radius: 8px; padding: 16px; margin: 20px 0;">
                <p style="color: #c2410c; font-size: 13px; font-weight: bold; margin: 0 0 8px 0;">YOUR ACCOUNT DETAILS</p>
                <p style="color: #1f2937; font-size: 14px; margin: 4px 0;"><strong>Name:</strong> ${fullName}</p>
                <p style="color: #1f2937; font-size: 14px; margin: 4px 0;"><strong>Email:</strong> ${email}</p>
                <p style="color: #1f2937; font-size: 14px; margin: 4px 0;"><strong>Phone:</strong> ${phone || 'Not provided'}</p>
              </div>
              <div style="text-align: center; margin: 24px 0;">
                <a href="https://obisco.store" style="background-color: #f97316; color: white; padding: 14px 32px; border-radius: 50px; text-decoration: none; font-weight: bold; font-size: 15px;">
                  Start Shopping Now
                </a>
              </div>
              <div style="background-color: #f9fafb; border-radius: 8px; padding: 16px; margin-top: 20px;">
                <p style="color: #374151; font-size: 13px; font-weight: bold; margin: 0 0 8px 0;">💳 PAYMENT METHODS WE ACCEPT</p>
                <p style="color: #6b7280; font-size: 13px; margin: 4px 0;">🏦 Fidelity Bank — 6315564573 (Ariogba Patrick Obinna)</p>
                <p style="color: #6b7280; font-size: 13px; margin: 4px 0;">📱 OPay — 9049863067 (Ariogba Patrick Obinna)</p>
              </div>
            </div>
            <div style="background-color: #111827; padding: 20px; border-radius: 0 0 12px 12px; text-align: center;">
              <p style="color: #9ca3af; font-size: 12px; margin: 0;">© 2025 OBISCO Store • Lagos, Nigeria</p>
              <p style="color: #6b7280; font-size: 11px; margin: 6px 0 0 0;">Questions? Contact us on WhatsApp: +234 904 986 3067</p>
            </div>
          </div>
        `,
      })
    } catch (emailErr) {
      console.log('Welcome email failed:', emailErr.message)
    }

    // Notify admin
    await notifyAdmin(fullName, email, phone, 'Email & Password')

    res.status(201).json({
      message: 'Account created successfully!',
      token: generateToken(user._id),
      user: {
        id: user._id,
        fullName: user.fullName,
        email: user.email,
        phone: user.phone,
      }
    })
  } catch (err) {
    res.status(500).json({ message: 'Server error', error: err.message })
  }
})

// @route POST /api/auth/login
router.post('/login', async (req, res) => {
  const { email, password } = req.body

  try {
    const user = await User.findOne({ email })
    if (!user) {
      return res.status(400).json({ message: 'Invalid email or password' })
    }

    const isMatch = await bcrypt.compare(password, user.password)
    if (!isMatch) {
      return res.status(400).json({ message: 'Invalid email or password' })
    }

    res.json({
      message: 'Signed in successfully!',
      token: generateToken(user._id),
      user: {
        id: user._id,
        fullName: user.fullName,
        email: user.email,
        phone: user.phone,
      }
    })
  } catch (err) {
    res.status(500).json({ message: 'Server error', error: err.message })
  }
})

// @route POST /api/auth/forgot-password
router.post('/forgot-password', async (req, res) => {
  const { email } = req.body

  try {
    const user = await User.findOne({ email })
    if (!user) {
      return res.status(404).json({ message: 'No account found with this email' })
    }

    const resetCode = crypto.randomInt(100000, 1000000).toString()
    user.resetPasswordToken = resetCode
    user.resetPasswordExpires = Date.now() + 3600000
    await user.save()

    await sendEmail({
      to: email,
      subject: '🔐 Your OBISCO Store Password Reset Code',
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
          <div style="background-color: #f97316; padding: 30px; border-radius: 12px 12px 0 0; text-align: center;">
            <h1 style="color: white; margin: 0; font-size: 28px;">OBISCO Store</h1>
          </div>
          <div style="background-color: #ffffff; padding: 30px; border: 1px solid #e5e7eb; border-top: none;">
            <h2 style="color: #1f2937; font-size: 22px;">Password Reset Code 🔐</h2>
            <p style="color: #6b7280; font-size: 15px; line-height: 1.6;">
              Hi <strong>${user.fullName}</strong>, use the code below to reset your password.
            </p>
            <div style="background-color: #fff7ed; border: 2px dashed #f97316; border-radius: 12px; padding: 24px; text-align: center; margin: 24px 0;">
              <p style="color: #9ca3af; font-size: 13px; margin: 0 0 8px 0; text-transform: uppercase; letter-spacing: 2px;">Your Reset Code</p>
              <p style="color: #f97316; font-size: 48px; font-weight: 900; letter-spacing: 12px; margin: 0;">${resetCode}</p>
            </div>
            <div style="background-color: #fff7ed; border: 1px solid #fed7aa; border-radius: 8px; padding: 14px; margin: 20px 0;">
              <p style="color: #c2410c; font-size: 13px; margin: 0;">
                ⚠️ This code expires in <strong>1 hour</strong>.
                If you did not request this, please ignore this email.
              </p>
            </div>
          </div>
          <div style="background-color: #111827; padding: 20px; border-radius: 0 0 12px 12px; text-align: center;">
            <p style="color: #9ca3af; font-size: 12px; margin: 0;">© 2025 OBISCO Store • Lagos, Nigeria</p>
          </div>
        </div>
      `,
    })

    res.json({ message: 'Reset code sent! Check your email.' })
  } catch (err) {
    res.status(500).json({ message: 'Server error', error: err.message })
  }
})

// @route POST /api/auth/reset-password
router.post('/reset-password', async (req, res) => {
  const { email, code, password } = req.body

  try {
    const user = await User.findOne({
      email,
      resetPasswordToken: code,
      resetPasswordExpires: { $gt: Date.now() },
    })

    if (!user) {
      return res.status(400).json({ message: 'Invalid or expired reset code' })
    }

    user.password = await bcrypt.hash(password, 10)
    user.resetPasswordToken = undefined
    user.resetPasswordExpires = undefined
    await user.save()

    await sendEmail({
      to: user.email,
      subject: '✅ Password Changed Successfully',
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
          <div style="background-color: #f97316; padding: 30px; border-radius: 12px 12px 0 0; text-align: center;">
            <h1 style="color: white; margin: 0;">OBISCO Store</h1>
          </div>
          <div style="background-color: #ffffff; padding: 30px; border: 1px solid #e5e7eb; border-top: none;">
            <h2 style="color: #1f2937;">Password Changed ✅</h2>
            <p style="color: #6b7280; font-size: 15px;">
              Hi <strong>${user.fullName}</strong>, your password has been successfully changed.
            </p>
          </div>
          <div style="background-color: #111827; padding: 20px; border-radius: 0 0 12px 12px; text-align: center;">
            <p style="color: #9ca3af; font-size: 12px; margin: 0;">© 2025 OBISCO Store</p>
          </div>
        </div>
      `,
    })

    res.json({ message: 'Password reset successful! You can now sign in.' })
  } catch (err) {
    res.status(500).json({ message: 'Server error', error: err.message })
  }
})

// @route POST /api/auth/google
router.post('/google', async (req, res) => {
  const { token } = req.body

  try {
    const response = await fetch(`https://www.googleapis.com/oauth2/v3/tokeninfo?id_token=${token}`)
    const googleUser = await response.json()

    if (!googleUser.email || googleUser.email_verified === 'false') {
      return res.status(400).json({ message: 'Invalid Google token' })
    }
    if (process.env.GOOGLE_CLIENT_ID && googleUser.aud !== process.env.GOOGLE_CLIENT_ID) {
      return res.status(400).json({ message: 'Invalid Google token' })
    }

    let user = await User.findOne({ email: googleUser.email })
    const isNewUser = !user

    if (!user) {
      const hashedPassword = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10)
      user = await User.create({
        fullName: googleUser.name,
        email: googleUser.email,
        phone: '',
        password: hashedPassword,
        isGoogleUser: true,
      })

      // Welcome email
      try {
        await sendEmail({
          to: googleUser.email,
          subject: '🎉 Welcome to OBISCO Store!',
          html: `
            <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
              <div style="background-color: #f97316; padding: 30px; border-radius: 12px 12px 0 0; text-align: center;">
                <h1 style="color: white; margin: 0; font-size: 28px;">OBISCO Store</h1>
              </div>
              <div style="background-color: #ffffff; padding: 30px; border-radius: 0 0 12px 12px;">
                <h2>Welcome, ${googleUser.name}! 🎉</h2>
                <p>You signed in with Google. Start shopping gadgets, fashion and lifestyle products on OBISCO Store!</p>
                <div style="text-align: center; margin: 24px 0;">
                  <a href="https://obisco.store" style="background-color: #f97316; color: white; padding: 14px 32px; border-radius: 50px; text-decoration: none; font-weight: bold;">
                    Start Shopping Now
                  </a>
                </div>
              </div>
            </div>
          `,
        })
      } catch (emailErr) {
        console.log('Welcome email failed:', emailErr.message)
      }

      // Notify admin
      await notifyAdmin(googleUser.name, googleUser.email, 'Not provided', 'Google Sign In')
    }

    const jwtToken = jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: '7d' })

    res.json({
      message: 'Google Sign In successful!',
      token: jwtToken,
      user: {
        id: user._id,
        fullName: user.fullName,
        email: user.email,
        phone: user.phone,
      }
    })
  } catch (err) {
    console.log('Google auth error:', err.message)
    res.status(500).json({ message: 'Server error', error: err.message })
  }
})

// @route POST /api/auth/google-userinfo
// Body: { accessToken } — the Google access token. Identity is verified with Google, never taken from the client.
router.post('/google-userinfo', async (req, res) => {
  const { accessToken } = req.body

  try {
    if (!accessToken || typeof accessToken !== 'string') {
      return res.status(400).json({ message: 'Invalid Google token' })
    }

    if (process.env.GOOGLE_CLIENT_ID) {
      const infoRes = await fetch(`https://www.googleapis.com/oauth2/v3/tokeninfo?access_token=${encodeURIComponent(accessToken)}`)
      const info = await infoRes.json()
      if (!infoRes.ok || (info.aud !== process.env.GOOGLE_CLIENT_ID && info.azp !== process.env.GOOGLE_CLIENT_ID)) {
        return res.status(400).json({ message: 'Invalid Google token' })
      }
    }

    const gRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` },
    })
    const userInfo = await gRes.json()

    if (!gRes.ok || !userInfo.email || userInfo.email_verified === false) {
      return res.status(400).json({ message: 'Invalid Google token' })
    }

    let user = await User.findOne({ email: userInfo.email })

    if (!user) {
      const hashedPassword = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10)
      user = await User.create({
        fullName: userInfo.name,
        email: userInfo.email,
        phone: '',
        password: hashedPassword,
        isGoogleUser: true,
      })

      try {
        await sendEmail({
          to: userInfo.email,
          subject: '🎉 Welcome to OBISCO Store!',
          html: `
            <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
              <div style="background-color: #f97316; padding: 30px; border-radius: 12px 12px 0 0; text-align: center;">
                <h1 style="color: white; margin: 0;">OBISCO Store</h1>
              </div>
              <div style="background-color: #ffffff; padding: 30px; border-radius: 0 0 12px 12px;">
                <h2>Welcome, ${userInfo.name}! 🎉</h2>
                <p>You signed in with Google. Start shopping gadgets, fashion and lifestyle products on OBISCO Store!</p>
                <div style="text-align: center; margin: 24px 0;">
                  <a href="https://obisco.store" style="background-color: #f97316; color: white; padding: 14px 32px; border-radius: 50px; text-decoration: none; font-weight: bold;">
                    Start Shopping Now
                  </a>
                </div>
              </div>
            </div>
          `,
        })
      } catch (emailErr) {
        console.log('Welcome email failed:', emailErr.message)
      }

      await notifyAdmin(userInfo.name, userInfo.email, 'Not provided', 'Google Sign In')
    }

    const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: '7d' })

    res.json({
      message: 'Google Sign In successful!',
      token,
      user: {
        id: user._id,
        fullName: user.fullName,
        email: user.email,
        phone: user.phone,
      }
    })
  } catch (err) {
    console.log('Google auth error:', err.message)
    res.status(500).json({ message: 'Server error', error: err.message })
  }
})

// @route GET /api/auth/users — get all users (admin)
router.get('/users', requireAdmin, async (req, res) => {
  try {
    const users = await User.find()
      .select('-password -resetPasswordToken -resetPasswordExpires')
      .sort({ createdAt: -1 })
    res.json(users)
  } catch (err) {
    res.status(500).json({ message: 'Server error', error: err.message })
  }
})

// Update profile
router.put('/update-profile', async (req, res) => {
  try {
    const token = req.headers.authorization?.split(' ')[1]
    if (!token) return res.status(401).json({ message: 'Unauthorized' })
    const decoded = jwt.verify(token, process.env.JWT_SECRET)
    const user = await User.findByIdAndUpdate(
      decoded.id,
      { fullName: req.body.fullName, phone: req.body.phone },
      { new: true }
    ).select('-password')
    res.json({ user })
  } catch (err) {
    res.status(500).json({ message: 'Failed to update profile' })
  }
})

// Change password
router.put('/change-password', async (req, res) => {
  try {
    const token = req.headers.authorization?.split(' ')[1]
    if (!token) return res.status(401).json({ message: 'Unauthorized' })
    const decoded = jwt.verify(token, process.env.JWT_SECRET)
    const user = await User.findById(decoded.id)
    const isMatch = await bcrypt.compare(req.body.currentPassword, user.password)
    if (!isMatch) return res.status(400).json({ message: 'Current password is incorrect' })
    user.password = await bcrypt.hash(req.body.newPassword, 10)
    await user.save()
    res.json({ message: 'Password changed successfully' })
  } catch (err) {
    res.status(500).json({ message: 'Failed to change password' })
  }
})

// @route DELETE /api/auth/delete-account
router.delete('/delete-account', async (req, res) => {
  const { email, password } = req.body
  try {
    const user = await User.findOne({ email })
    if (!user) {
      return res.status(404).json({ message: 'No account found with this email' })
    }
    const isMatch = await bcrypt.compare(password, user.password)
    if (!isMatch) {
      return res.status(400).json({ message: 'Incorrect password' })
    }
    await User.findByIdAndDelete(user._id)
    res.json({ message: 'Account deleted successfully' })
  } catch (err) {
    res.status(500).json({ message: 'Server error', error: err.message })
  }
})

export default router