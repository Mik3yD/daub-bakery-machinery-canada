// Quote form handler for daubbakerymachinery.ca
// Sends the request to info@ and an auto-reply to the customer, both through Zoho Mail.
// Needs these Netlify environment variables:
//   ZOHO_SMTP_USER      info@daubbakerymachinery.ca
//   ZOHO_SMTP_PASS      a Zoho app-specific password (never the real account password)
// Optional:
//   ZOHO_SMTP_HOST      defaults to smtp.zohocloud.ca (Zoho's Canadian data centre)
//   QUOTE_TO            where requests go, defaults to ZOHO_SMTP_USER
import nodemailer from "nodemailer";

const ALLOWED = /^https:\/\/(www\.)?(daubbakerymachinery|dbmachinery)\.ca$/;
const EMAIL_RE = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}\.[a-z]{2,}$/i;
const MAX = { name: 120, business: 160, email: 200, province: 60, machine: 120, message: 4000 };
const recent = new Map(); // simple per-instance rate limit

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const clean = (v, n) => String(v ?? "").replace(/[\r\n]+/g, n === "message" ? "\n" : " ").trim().slice(0, MAX[n]);
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const TEXT = {
  en: {
    subject: "We received your quote request — Daub Bakery Machinery Canada",
    hello: (n) => `Hi ${n},`,
    body: "Thank you for contacting Daub Bakery Machinery Canada. We have received your quote request and will reply within one business day with a model recommendation and Canadian pricing.",
    add: "If you have anything to add, simply reply to this email.",
    copy: "Here is a copy of your request:",
    sign: "Daub Bakery Machinery Canada\nLicensed Canadian distributor of Daub\ninfo@daubbakerymachinery.ca · daubbakerymachinery.ca",
    labels: { name: "Name", business: "Bakery or business", email: "Email", province: "Province", machine: "Machine", message: "What you bake" },
  },
  fr: {
    subject: "Nous avons reçu votre demande de soumission — Daub Bakery Machinery Canada",
    hello: (n) => `Bonjour ${n},`,
    body: "Merci d’avoir communiqué avec Daub Bakery Machinery Canada. Nous avons bien reçu votre demande de soumission et vous répondrons d’ici un jour ouvrable avec une recommandation de modèle et un prix canadien.",
    add: "Pour ajouter des précisions, répondez simplement à ce courriel.",
    copy: "Voici une copie de votre demande :",
    sign: "Daub Bakery Machinery Canada\nDistributeur canadien autorisé de Daub\ninfo@daubbakerymachinery.ca · daubbakerymachinery.ca",
    labels: { name: "Nom", business: "Boulangerie ou entreprise", email: "Courriel", province: "Province", machine: "Machine", message: "Ce que vous cuisez" },
  },
};

const table = (rows) =>
  `<table cellpadding="8" cellspacing="0" style="border-collapse:collapse;font:14px Arial,sans-serif">${rows
    .map(([k, v]) => `<tr><td style="border:1px solid #ddd;background:#f5f3ef;font-weight:bold;vertical-align:top">${esc(k)}</td><td style="border:1px solid #ddd;white-space:pre-wrap">${esc(v || "—")}</td></tr>`)
    .join("")}</table>`;

export default async (req) => {
  if (req.method !== "POST") return json(405, { ok: false });
  const origin = req.headers.get("origin") || "";
  if (!ALLOWED.test(origin)) return json(403, { ok: false });

  let d;
  try { d = await req.json(); } catch { return json(400, { ok: false }); }

  // Spam checks: hidden field must be empty, and the form must have been open at least 3 seconds.
  if (d._honey) return json(200, { ok: true });
  const age = Date.now() - Number(d._ts || 0);
  if (!(age > 3000 && age < 86400000)) return json(200, { ok: true });

  const f = {};
  for (const k of Object.keys(MAX)) f[k] = clean(d[k], k);
  if (!f.name || !EMAIL_RE.test(f.email)) return json(400, { ok: false, error: "invalid" });
  const lang = d.language === "FR" ? "fr" : "en";

  const ip = req.headers.get("x-nf-client-connection-ip") || "x";
  const now = Date.now();
  const hits = (recent.get(ip) || []).filter((t) => now - t < 600000);
  if (hits.length >= 5) return json(429, { ok: false });
  recent.set(ip, [...hits, now]);

  const user = process.env.ZOHO_SMTP_USER;
  const pass = process.env.ZOHO_SMTP_PASS;
  if (!user || !pass) return json(500, { ok: false, error: "not configured" });
  const to = process.env.QUOTE_TO || user;

  const tx = nodemailer.createTransport({
    host: process.env.ZOHO_SMTP_HOST || "smtp.zohocloud.ca",
    port: Number(process.env.ZOHO_SMTP_PORT || 465),
    secure: Number(process.env.ZOHO_SMTP_PORT || 465) === 465,
    auth: { user, pass },
  });
  const from = `"Daub Bakery Machinery Canada" <${user}>`;
  const L = TEXT.en.labels;
  const rows = Object.keys(MAX).map((k) => [L[k], f[k]]);

  try {
    // 1. The request, to you. Reply goes straight to the customer.
    await tx.sendMail({
      from, to, replyTo: `"${f.name.replace(/"/g, "")}" <${f.email}>`,
      subject: `Quote request: ${f.business || f.name}${lang === "fr" ? " (FR)" : ""}`,
      text: rows.map(([k, v]) => `${k}: ${v || "—"}`).join("\n") + `\nLanguage: ${lang.toUpperCase()}`,
      html: `<p style="font:14px Arial,sans-serif">New quote request from the website (${lang.toUpperCase()}):</p>${table(rows)}`,
    });

    // 2. The auto-reply, to the customer, from info@.
    const t = TEXT[lang];
    const crow = Object.keys(MAX).map((k) => [t.labels[k], f[k]]);
    await tx.sendMail({
      from, to: f.email, replyTo: to,
      subject: t.subject,
      text: `${t.hello(f.name)}\n\n${t.body}\n\n${t.add}\n\n${t.copy}\n${crow.map(([k, v]) => `${k}: ${v || "—"}`).join("\n")}\n\n${t.sign}`,
      html: `<div style="font:15px/1.5 Arial,sans-serif;color:#15171C;max-width:600px">
<p>${esc(t.hello(f.name))}</p><p>${esc(t.body)}</p><p>${esc(t.add)}</p>
<p style="margin-top:24px">${esc(t.copy)}</p>${table(crow)}
<p style="margin-top:24px;white-space:pre-line;color:#555">${esc(t.sign)}</p></div>`,
      headers: { "Auto-Submitted": "auto-replied" },
    });
  } catch (e) {
    console.error("send failed", e && e.message);
    return json(502, { ok: false });
  }
  return json(200, { ok: true });
};
