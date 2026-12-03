"use strict";

const authService = require("../services/auth.service");

function handleAuthError(res, error) {
    const statusCode = error.statusCode || error.status || 500;
    return res.status(statusCode).json({
        success: false,
        message: error.message || "Authentication failed.",
    });
}

exports.getStatus = (_req, res) => {
    return res.status(200).json({
        success: true,
        ...authService.getAuthStatus(),
    });
};

exports.signup = async (req, res) => {
    try {
        const result = await authService.signupWithGmail(req.body || {});
        return res.status(201).json({
            success: true,
            ...result,
        });
    } catch (error) {
        return handleAuthError(res, error);
    }
};

exports.verifyEmail = async (req, res) => {
    try {
        const result = await authService.verifyGmailOtp(req.body || {});
        return res.status(200).json({
            success: true,
            ...result,
        });
    } catch (error) {
        return handleAuthError(res, error);
    }
};

exports.resendVerification = async (req, res) => {
    try {
        const result = await authService.resendVerificationEmail(req.body || {});
        return res.status(200).json({
            success: true,
            ...result,
        });
    } catch (error) {
        return handleAuthError(res, error);
    }
};

exports.login = async (req, res) => {
    try {
        const result = await authService.loginWithGmail(req.body || {});
        return res.status(200).json({
            success: true,
            ...result,
        });
    } catch (error) {
        return handleAuthError(res, error);
    }
};

exports.refresh = async (req, res) => {
    try {
        const result = await authService.refreshUserSession(req.body || {});
        return res.status(200).json({
            success: true,
            ...result,
        });
    } catch (error) {
        return handleAuthError(res, error);
    }
};

exports.me = async (req, res) => {
    try {
        const authHeader = req.get("authorization") || "";
        const token = authHeader.toLowerCase().startsWith("bearer ")
            ? authHeader.slice(7).trim()
            : "";
        const user = await authService.verifyAccessToken(token);
        return res.status(200).json({
            success: true,
            user,
        });
    } catch (error) {
        return handleAuthError(res, error);
    }
};

exports.logout = (_req, res) => {
    return res.status(200).json({
        success: true,
        message: "Signed out successfully.",
    });
};
