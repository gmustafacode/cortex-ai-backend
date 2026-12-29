import axios from "axios";
import SocialAccount from "../../models/socialAccount.model.js";
import { resolveAccountAccessToken } from "../../integrations/adapter.interface.js";

export const debugX = async (req, res) => {
    try {
        if (!req.userId) {
            return res.status(401).json({ success: false, message: "Authentication required" });
        }
        const account = await SocialAccount.findOne({ userId: req.userId, platform: "x" });
        if (!account) {
            return res.status(404).json({ success: false, message: "X account not connected" });
        }

        const token = resolveAccountAccessToken(account);
        if (!token) {
            return res.status(401).json({ success: false, message: "X access token missing; reconnect account." });
        }

        const userResponse = await axios.get("https://api.x.com/2/users/me", {
            headers: { Authorization: `Bearer ${token}` },
            params: { "user.fields": "id,name,username,description,profile_image_url,created_at,public_metrics" },
        });

        return res.json({
            success: true,
            message: "X API debug successful",
            api: { endpoint: "/2/users/me", status: userResponse.status },
            response: userResponse.data,
        });
    } catch (error) {
        return res.status(error.response?.status || 500).json({
            success: false,
            message: "X API debug failed",
            error: error.response?.data || error.message,
        });
    }
};
