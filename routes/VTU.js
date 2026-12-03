import express from 'express';
import axios from 'axios';
import { deductFromWallet, refundToWallet } from './wallet.js';
import UsedReference from '../models/UsedReference.js';
import { getUserId, requireAdmin } from '../utils/auth.js';

const router = express.Router();

const PAY_URL = process.env.VTPASS_BASE_URL || 'https://vtpass.com/api';

const getHeaders = () => ({
  'api-key': process.env.VTPASS_API_KEY,
  'public-key': process.env.VTPASS_PUBLIC_KEY,
});

const postHeaders = () => ({
  'api-key': process.env.VTPASS_API_KEY,
  'secret-key': process.env.VTPASS_SECRET_KEY,
  'Content-Type': 'application/json',
});

const generateRequestId = () => {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}${Date.now()}`;
};

const verifyCache = new Map();

const isValidPhone = (p) => /^0\d{10}$/.test(String(p || ''));

// ─── VTPASS FLOAT CHECK: don't take money we can't deliver on ─────────────────
// Cached so anonymous requests can never hammer VTpass. If VTpass can't be
// reached we allow the purchase (payment checks and refunds still protect us).
let floatCache = { value: null, at: 0 };

const hasEnoughFloat = async (amount) => {
  try {
    const low = floatCache.value !== null && floatCache.value < amount;
    const ttl = low ? 10 * 1000 : 60 * 1000; // re-check sooner after a low reading, so a top-up works fast
    if (floatCache.value === null || Date.now() - floatCache.at > ttl) {
      const r = await axios.get(`${PAY_URL}/balance`, { headers: getHeaders(), timeout: 8000 });
      const bal = Number(r.data?.contents?.balance);
      if (!Number.isFinite(bal)) return true;
      floatCache = { value: bal, at: Date.now() };
    }
    return floatCache.value >= amount;
  } catch {
    return true;
  }
};

const FLOAT_LOW_MSG = 'Service temporarily unavailable. Please try again shortly. You have not been charged.';

// ─── PAYSTACK: confirm this exact amount was paid ─────────────────────────────
const verifyPaystack = async (reference, amount) => {
  const r = await axios.get(
    `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
    { headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` } }
  );
  const d = r.data?.data;
  if (d?.status !== 'success') throw new Error('Payment not confirmed');
  if (d.amount !== Math.round(amount * 100)) throw new Error('Payment amount does not match');
};

// ─── VTPASS: use their price for data and cable, never the client's ───────────
const getPlanPrice = async (serviceID, variationCode) => {
  const r = await axios.get(`${PAY_URL}/service-variations?serviceID=${serviceID}`, {
    headers: getHeaders(),
  });
  const plan = r.data?.content?.variations?.find((v) => v.variation_code === variationCode);
  if (!plan) throw new Error('Plan not found');
  return Number(plan.variation_amount);
};

// ─── SHARED PURCHASE FLOW: pay first, then deliver, refund on failure ─────────
const processPurchase = async (req, res, { label, amount, payload }) => {
  const userId = getUserId(req); // from the login token, never from the body
  const { paymentMethod, paystackRef } = req.body;
  const ref = `VTU_${Date.now()}`;
  let paidBy;

  // 1. Take payment
  try {
    if (paymentMethod === 'wallet') {
      if (!userId) return res.status(401).json({ error: 'Login required to pay with wallet' });
      if (!(await hasEnoughFloat(amount))) return res.status(503).json({ error: FLOAT_LOW_MSG });
      await deductFromWallet(userId, amount, label, ref);
      paidBy = 'wallet';
    } else {
      if (!paystackRef || !String(paystackRef).startsWith('vtu_')) {
        return res.status(400).json({ error: 'Valid payment reference required' });
      }
      await verifyPaystack(paystackRef, amount);
      try {
        await UsedReference.create({ reference: paystackRef }); // blocks reuse
      } catch {
        return res.status(409).json({ error: 'This payment has already been used' });
      }
      paidBy = 'card';
    }
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  // 2. Undo payment if delivery fails
  const undo = async (why) => {
    if (paidBy === 'wallet') {
      await refundToWallet(userId, amount, `Refund — ${why}`, `REFUND_${ref}`);
    } else if (paidBy === 'card') {
      // Release the reference so the customer can retry without paying twice
      await UsedReference.deleteOne({ reference: paystackRef }).catch(() => {});
      console.error(`⚠️ CARD PAYMENT NOT DELIVERED: ${paystackRef} ₦${amount} (${label}) — retry or refund manually`);
    }
  };

  // 3. Deliver via VTpass
  try {
    const response = await axios.post(
      `${PAY_URL}/pay`,
      { request_id: generateRequestId(), ...payload },
      { headers: postHeaders() }
    );
    const result = response.data;
    console.log(`${label} response:`, JSON.stringify(result));

    // 000 = delivered, 099 = still processing (do not refund, requery instead)
    if (result?.code === '000' && floatCache.value !== null) floatCache.value -= amount;
    if (result?.code === '018') floatCache = { value: 0, at: Date.now() }; // VTpass says our float is empty
    if (result?.code !== '000' && result?.code !== '099') {
      await undo(`${label} failed`).catch((e) => console.error('Undo failed:', e.message));
    }
    return res.json(result);
  } catch (error) {
    await undo(`${label} error`).catch((e) => console.error('Undo failed:', e.message));
    console.error(`${label} error:`, error.response?.data || error.message);
    return res.status(500).json({ error: error.response?.data || error.message });
  }
};

// ─── GET VTPASS WALLET BALANCE (admin only) ───────────────────────────────────
router.get('/balance', requireAdmin, async (req, res) => {
  try {
    const response = await axios.get(`${PAY_URL}/balance`, { headers: getHeaders() });
    res.json(response.data);
  } catch (error) {
    console.error('Balance error:', error.response?.data || error.message);
    res.status(500).json({ error: error.response?.data || error.message });
  }
});

// ─── CAN WE SERVE THIS AMOUNT? (called before the card payment window opens) ──
router.get('/available', async (req, res) => {
  const amount = Number(req.query.amount);
  if (!(amount > 0)) return res.status(400).json({ ok: false });
  res.json({ ok: await hasEnoughFloat(amount) });
});

// ─── GET SERVICE VARIATIONS ───────────────────────────────────────────────────
router.get('/variations/:serviceID', async (req, res) => {
  try {
    const { serviceID } = req.params;
    const response = await axios.get(`${PAY_URL}/service-variations?serviceID=${serviceID}`, {
      headers: getHeaders(),
    });
    res.json(response.data);
  } catch (error) {
    console.error('Variations error:', error.response?.data || error.message);
    res.status(500).json({ error: error.response?.data || error.message });
  }
});

// ─── VERIFY METER / SMART CARD ────────────────────────────────────────────────
router.post('/verify', async (req, res) => {
  const { billersCode, serviceID, type } = req.body;
  if (!billersCode || !serviceID) {
    return res.status(400).json({ error: 'billersCode and serviceID are required' });
  }

  const cacheKey = `${billersCode}_${serviceID}_${type}`;
  if (verifyCache.has(cacheKey)) {
    const cached = verifyCache.get(cacheKey);
    if (Date.now() - cached.timestamp < 30 * 60 * 1000) {
      return res.json(cached.data);
    }
  }

  try {
    const response = await axios.post(
      `${PAY_URL}/merchant-verify`,
      { billersCode, serviceID, type },
      { headers: postHeaders() }
    );

    if (verifyCache.size > 500) verifyCache.clear();
    verifyCache.set(cacheKey, { data: response.data, timestamp: Date.now() });
    res.json(response.data);
  } catch (error) {
    console.error('Verify error status:', error.response?.status);
    console.error('Verify error data:', JSON.stringify(error.response?.data, null, 2));
    res.status(500).json({ error: error.response?.data || error.message });
  }
});

// ─── BUY AIRTIME ──────────────────────────────────────────────────────────────
router.post('/airtime', async (req, res) => {
  const { network, phone } = req.body;
  const amount = Number(req.body.amount);

  if (!['mtn', 'airtel', 'glo', 'etisalat'].includes(network) || !isValidPhone(phone) || !(amount >= 50)) {
    return res.status(400).json({ error: 'Valid network, 11-digit phone and amount (min ₦50) required' });
  }

  return processPurchase(req, res, {
    label: `Airtime ${network} ₦${amount} to ${phone}`,
    amount,
    payload: { serviceID: network, amount, phone },
  });
});

// ─── BUY DATA ─────────────────────────────────────────────────────────────────
router.post('/data', async (req, res) => {
  const { network, phone, variationCode } = req.body;

  if (!network || !isValidPhone(phone) || !variationCode) {
    return res.status(400).json({ error: 'network, valid phone, and variationCode are required' });
  }

  let amount;
  try {
    amount = await getPlanPrice(network, variationCode);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }

  return processPurchase(req, res, {
    label: `Data ${network} ₦${amount} to ${phone}`,
    amount,
    payload: { serviceID: network, billersCode: phone, variation_code: variationCode, amount, phone },
  });
});

// ─── PAY ELECTRICITY ──────────────────────────────────────────────────────────
router.post('/electricity', async (req, res) => {
  const { disco, meterNumber, meterType, phone } = req.body;
  const amount = Number(req.body.amount);

  if (!disco || !meterNumber || !['prepaid', 'postpaid'].includes(meterType) || !isValidPhone(phone) || !(amount >= 500)) {
    return res.status(400).json({ error: 'All fields are required (min ₦500)' });
  }

  return processPurchase(req, res, {
    label: `Electricity ${disco} ₦${amount} (${meterNumber})`,
    amount,
    payload: { serviceID: disco, billersCode: meterNumber, variation_code: meterType, amount, phone },
  });
});

// ─── PAY CABLE TV ─────────────────────────────────────────────────────────────
router.post('/cable', async (req, res) => {
  const { provider, smartCardNumber, variationCode, phone } = req.body;

  if (!provider || !smartCardNumber || !variationCode || !isValidPhone(phone)) {
    return res.status(400).json({ error: 'All fields are required' });
  }

  let amount;
  try {
    amount = await getPlanPrice(provider, variationCode);
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }

  return processPurchase(req, res, {
    label: `Cable ${provider} ₦${amount} (${smartCardNumber})`,
    amount,
    payload: { serviceID: provider, billersCode: smartCardNumber, variation_code: variationCode, amount, phone },
  });
});

// ─── QUERY TRANSACTION (admin only) ───────────────────────────────────────────
router.post('/requery', requireAdmin, async (req, res) => {
  try {
    const { requestId } = req.body;
    const response = await axios.post(
      `${PAY_URL}/requery`,
      { request_id: requestId },
      { headers: postHeaders() }
    );
    res.json(response.data);
  } catch (error) {
    console.error('Requery error:', error.response?.data || error.message);
    res.status(500).json({ error: error.response?.data || error.message });
  }
});

export default router;