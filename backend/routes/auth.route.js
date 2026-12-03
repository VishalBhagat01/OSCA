"use strict";

const express = require("express");
const {
    getStatus,
    signup,
    verifyEmail,
    resendVerification,
    login,
    refresh,
    me,
    logout,
} = require("../controllers/auth.controller");

function createAuthRouter({ readLimiter, mutationLimiter } = {}) {
    const router = express.Router();
    const passThrough = (_req, _res, next) => next();
    const readGuard = readLimiter || passThrough;
    const mutationGuard = mutationLimiter || passThrough;

    router.get("/status", readGuard, getStatus);
    router.post("/signup", mutationGuard, signup);
    router.post("/verify-email", mutationGuard, verifyEmail);
    router.post("/resend-verification", mutationGuard, resendVerification);
    router.post("/login", mutationGuard, login);
    router.post("/refresh", mutationGuard, refresh);
    router.get("/me", readGuard, me);
    router.post("/logout", logout);

    return router;
}

module.exports = createAuthRouter();
module.exports.createAuthRouter = createAuthRouter;
