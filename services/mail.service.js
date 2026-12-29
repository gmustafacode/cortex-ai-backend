import axios from "axios";

/**
 * Sends transactional email via Resend when RESEND_API_KEY is configured.
 * Returns { sent: false, reason } cleanly when not configured — never fabricates delivery.
 */
export async function sendEmail({ to, subject, html, text }) {
    const apiKey = process.env.RESEND_API_KEY;
    const from = process.env.EMAIL_FROM || "noreply@cortexai.local";
    if (!apiKey) {
        return { sent: false, reason: "RESEND_API_KEY not configured" };
    }
    try {
        const res = await axios.post(
            "https://api.resend.com/emails",
            { from, to: Array.isArray(to) ? to : [to], subject, html, text },
            {
                headers: {
                    Authorization: `Bearer ${apiKey}`,
                    "Content-Type": "application/json",
                },
                timeout: 15000,
            }
        );
        return { sent: true, id: res.data?.id || null };
    } catch (err) {
        return { sent: false, reason: err.response?.data?.message || err.message };
    }
}
