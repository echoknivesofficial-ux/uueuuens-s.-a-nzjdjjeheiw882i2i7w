const crypto = require("crypto");
const express = require("express");

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3000;
const PAYOUT_WALLET =
  process.env.PAYOUT_WALLET || "0x499077335f59c0c5c140a8bc80c322143619d6f2";
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || "").replace(/\/$/, "");
const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY; // server only
const STORE_FEE_USD = 1; // price is decided here, not by the browser

const ALLOWED_ORIGINS = [
  "https://larplocks.com",
  "https://www.larplocks.com",
  // add any other origin you test from
];

// ---------- Supabase REST helper (no extra npm package) ----------
async function db(path, { method = "GET", body, prefer } = {}) {
  const headers = {
    apikey: SUPABASE_SERVICE_KEY,
    Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
    "Content-Type": "application/json",
  };
  if (prefer) headers.Prefer = prefer;
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch (e) {}
  if (!r.ok) {
    throw new Error(`Supabase ${r.status}: ${text.slice(0, 300)}`);
  }
  return data;
}

// ---------- CORS ----------
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  }
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

// ---------- basic routes ----------
app.get("/", (req, res) => res.send("Card2Crypto API service is running."));
app.get("/health", (req, res) => res.json({ ok: true }));

// ---------- 1. create checkout ----------
app.post("/checkout", async (req, res) => {
  try {
    const body = req.body || {};
    const orderId = String(body.orderId || "").slice(0, 60);
    const email = String(body.email || "").trim().slice(0, 200);
    const userId = String(body.userId || "").trim();
    const currency = "USD";
    const provider = String(body.provider || "moonpay").slice(0, 30);

    if (!orderId || !email) {
      return res.status(400).json({ error: "orderId and email required" });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: "Invalid email" });
    }
    if (!/^[0-9a-f-]{36}$/i.test(userId)) {
      return res.status(400).json({ error: "userId required" });
    }
    if (!PUBLIC_BASE_URL) {
      return res.status(500).json({ error: "PUBLIC_BASE_URL not set" });
    }
    if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
      return res.status(500).json({ error: "Supabase env vars not set" });
    }

    const token = crypto.randomBytes(12).toString("hex");
    const callback = `${PUBLIC_BASE_URL}/callback?orderId=${encodeURIComponent(
      orderId
    )}&token=${token}`;

    const walletUrl = new URL("https://api.card2crypto.org/control/wallet.php");
    walletUrl.searchParams.set("address", PAYOUT_WALLET);
    walletUrl.searchParams.set("callback", callback);

    const walletRes = await fetch(walletUrl);
    const wallet = await walletRes.json();
    const addressIn = wallet.address_in || wallet.address;

    if (!addressIn) {
      return res
        .status(502)
        .json({ error: "No temporary address returned", wallet });
    }

    await db("payment_orders", {
      method: "POST",
      prefer: "return=minimal",
      body: {
        order_id: orderId,
        user_id: userId,
        email,
        amount: STORE_FEE_USD,
        currency,
        token,
        paid: false,
      },
    });

    const payUrl = new URL("https://pay.card2crypto.org/process-payment.php");
    payUrl.searchParams.set("address", addressIn);
    payUrl.searchParams.set("amount", String(STORE_FEE_USD));
    payUrl.searchParams.set("provider", provider);
    payUrl.searchParams.set("email", email);
    payUrl.searchParams.set("currency", currency);

    res.json({ checkoutUrl: payUrl.toString() });
  } catch (err) {
    console.error("/checkout error:", err);
    res.status(502).json({ error: "Payment gateway error. Try again." });
  }
});

// ---------- 2. payment callback ----------
app.get("/callback", async (req, res) => {
  try {
    const orderId = String(req.query.orderId || "");
    const token = String(req.query.token || "");
    if (!orderId || !token || !SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
      return res.status(403).send("Invalid callback");
    }

    const rows = await db(
      `payment_orders?order_id=eq.${encodeURIComponent(orderId)}&select=*`
    );
    const order = rows && rows[0];

    if (!order || order.token !== token) {
      return res.status(403).send("Invalid callback");
    }

    if (!order.paid) {
      await db(`payment_orders?order_id=eq.${encodeURIComponent(orderId)}`, {
        method: "PATCH",
        prefer: "return=minimal",
        body: { paid: true, callback_query: req.query },
      });

      // unlock the store builder for this user
      await db("sellers?on_conflict=user_id", {
        method: "POST",
        prefer: "resolution=merge-duplicates,return=minimal",
        body: { user_id: order.user_id, paid: true },
      });

      console.log("Verified & fulfilled:", orderId);
    }

    res.status(200).send("OK");
  } catch (err) {
    console.error("/callback error:", err);
    res.status(500).send("Error");
  }
});

app.listen(PORT, () => console.log(`Listening on ${PORT}`));
