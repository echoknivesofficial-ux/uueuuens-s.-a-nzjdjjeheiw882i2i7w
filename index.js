const crypto = require("crypto");
const express = require("express");

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3000;
const PAYOUT_WALLET =
  process.env.PAYOUT_WALLET || "0x499077335f59c0c5c140a8bc80c322143619d6f2";
const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL;

const orders = new Map();

// Root route
app.get("/", (req, res) => {
  res.send("Card2Crypto API service is running.");
});

// Health check
app.get("/health", (req, res) => {
  res.json({ ok: true });
});

// 1. Create wallet + return hosted redirect URL
app.post("/checkout", async (req, res) => {
  const { orderId, amount, email, currency = "USD", provider = "moonpay" } = req.body;
  if (!orderId || !amount || !email) {
    return res.status(400).json({ error: "orderId, amount, and email required" });
  }
  if (!PUBLIC_BASE_URL) {
    return res.status(500).json({ error: "PUBLIC_BASE_URL not set" });
  }

  const token = crypto.randomBytes(12).toString("hex");
  const callback = `${PUBLIC_BASE_URL}/callback?orderId=${encodeURIComponent(orderId)}&token=${token}`;

  const walletUrl = new URL("https://api.card2crypto.org/control/wallet.php");
  walletUrl.searchParams.set("address", PAYOUT_WALLET);
  walletUrl.searchParams.set("callback", callback);

  const walletRes = await fetch(walletUrl);
  const wallet = await walletRes.json();
  const addressIn = wallet.address_in || wallet.address;

  if (!addressIn) {
    return res.status(502).json({ error: "No temporary address returned", wallet });
  }

  orders.set(orderId, { orderId, amount, currency, email, token, paid: false });

  const payUrl = new URL("https://pay.card2crypto.org/process-payment.php");
  payUrl.searchParams.set("address", addressIn);
  payUrl.searchParams.set("amount", String(amount));
  payUrl.searchParams.set("provider", provider);
  payUrl.searchParams.set("email", email);
  payUrl.searchParams.set("currency", currency);

  res.json({ checkoutUrl: payUrl.toString() });
});

// 2. Payment callback -> verify before fulfillment
app.get("/callback", async (req, res) => {
  const { orderId, token } = req.query;
  const order = orders.get(String(orderId || ""));

  if (!order || order.token !== token) {
    return res.status(403).send("Invalid callback");
  }

  if (!order.paid) {
    order.paid = true;
    order.callbackQuery = req.query;
    // Fulfill order here after verification
    console.log("Verified & fulfilled:", order.orderId);
  }

  res.status(200).send("OK");
});

app.listen(PORT, () => console.log(`Listening on ${PORT}`));
