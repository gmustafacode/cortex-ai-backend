import axios from "axios";

import SocialAccount from "../models/socialAccount.model.js";
import { resolveAccountAccessToken } from "../integrations/adapter.interface.js";


// =====================================================
// CONFIG
// =====================================================

const getApiVersion = () => {
    return process.env.INSTAGRAM_API_VERSION || "v25.0";
};


const getGraphBaseUrl = () => {
    return `https://graph.instagram.com/${getApiVersion()}`;
};


// =====================================================
// GET STORED INSTAGRAM ACCOUNT
// =====================================================

export const getInstagramAccount = async (userId) => {
    if (!userId) {
        const error = new Error("Authentication required to access Instagram account");
        error.statusCode = 401;
        throw error;
    }

    const account = await SocialAccount.findOne({
        userId: String(userId),
        platform: "instagram",
    });


    if (!account) {

        const error = new Error(
            "Instagram account is not connected"
        );

        error.statusCode = 404;

        throw error;
    }


    const resolvedToken = resolveAccountAccessToken(account);
    if (!resolvedToken) {
        const error = new Error("Instagram access token is missing");
        error.statusCode = 401;
        throw error;
    }
    account.resolvedAccessToken = resolvedToken;

    return account;
};


// =====================================================
// GRAPH GET
// =====================================================

export const instagramGraphGet = async (
    endpoint,
    params = {},
    userId
) => {

    const account =
        await getInstagramAccount(userId);


    const cleanEndpoint =
        endpoint.replace(/^\/+/, "");


    const url =
        `${getGraphBaseUrl()}/${cleanEndpoint}`;


    try {

        const response =
            await axios.get(url, {

                params: {
                    ...params,
                    access_token:
                        account.resolvedAccessToken || resolveAccountAccessToken(account)
                }

            });


        return response.data;

    } catch (error) {

        throw error;
    }
};


// =====================================================
// GRAPH POST
// =====================================================

export const instagramGraphPost = async (
    endpoint,
    body = {},
    userId
) => {

    const account =
        await getInstagramAccount(userId);


    const cleanEndpoint =
        endpoint.replace(/^\/+/, "");


    const url =
        `${getGraphBaseUrl()}/${cleanEndpoint}`;


    const formData =
        new URLSearchParams();


    Object.entries(body).forEach(
        ([key, value]) => {

            if (
                value !== undefined &&
                value !== null
            ) {

                formData.append(
                    key,
                    String(value)
                );
            }
        }
    );


    formData.append(
        "access_token",
        account.resolvedAccessToken || resolveAccountAccessToken(account)
    );


    try {

        const response =
            await axios.post(
                url,
                formData.toString(),
                {
                    headers: {
                        "Content-Type":
                            "application/x-www-form-urlencoded"
                    }
                }
            );


        return response.data;

    } catch (error) {

        throw error;
    }
};


// =====================================================
// GRAPH DELETE
// =====================================================

export const instagramGraphDelete = async (
    endpoint,
    userId
) => {

    const account =
        await getInstagramAccount(userId);


    const cleanEndpoint =
        endpoint.replace(/^\/+/, "");


    const url =
        `${getGraphBaseUrl()}/${cleanEndpoint}`;


    const response =
        await axios.delete(url, {

            params: {
                access_token:
                    account.resolvedAccessToken || resolveAccountAccessToken(account)
            }

        });


    return response.data;
};


// =====================================================
// ERROR FORMATTER
// =====================================================

export const getInstagramError = (
    error
) => {

    return (
        error?.response?.data ||
        {
            message:
                error?.message ||
                "Unknown Instagram API error"
        }
    );
};