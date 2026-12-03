import { useEffect, useState } from "react";
import { useNavigate, useSearchParams, Link } from "react-router-dom";
import toast from "react-hot-toast";
import { Loader2, CheckCircle2, XCircle } from "lucide-react";

import authService from "../services/authService";
import { useAuth } from "../context/useAuth";
import Button from "../components/ui/Button";

export const AuthCallback = () => {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { applySession } = useAuth();
  const [status, setStatus] = useState("verifying"); // "verifying" | "success" | "error"
  const [errorMessage, setErrorMessage] = useState("");

  useEffect(() => {
    let active = true;

    async function completeVerification() {
      try {
        // 1. Handle PKCE/OTP token_hash query parameters (?token_hash=...&type=signup)
        const tokenHash = searchParams.get("token_hash");
        const type = searchParams.get("type") || "signup";

        if (tokenHash) {
          const res = await authService.verifyEmail({ tokenHash, type });
          if (!active) return;
          if (res.session && res.user) {
            applySession(res.session, res.user);
            setStatus("success");
            toast.success("Gmail verified!");
            setTimeout(() => navigate("/"), 1000);
            return;
          }
        }

        // 2. Handle implicit hash redirect (#access_token=...&refresh_token=...)
        const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ""));
        const accessToken = hashParams.get("access_token");
        const refreshToken = hashParams.get("refresh_token");

        if (accessToken) {
          const me = await authService.getMe(accessToken);
          if (!active) return;
          applySession(
            { accessToken, refreshToken: refreshToken || "", tokenType: "bearer" },
            me.user
          );
          setStatus("success");
          toast.success("Gmail verified!");
          setTimeout(() => navigate("/"), 1000);
          return;
        }

        const hashError = hashParams.get("error_description") || searchParams.get("error_description");
        throw new Error(hashError || "Missing verification token in callback URL.");
      } catch (err) {
        if (!active) return;
        setStatus("error");
        setErrorMessage(err.response?.data?.message || err.message || "Email verification failed.");
      }
    }

    completeVerification();
    return () => {
      active = false;
    };
  }, [searchParams, applySession, navigate]);

  return (
    <div className="min-h-screen bg-[#0A0A0A] flex items-center justify-center px-4">
      <div className="w-full max-w-md rounded-2xl border border-white/8 bg-[#111111] p-8 text-center space-y-4">
        {status === "verifying" && (
          <>
            <Loader2 className="h-8 w-8 text-orange-400 animate-spin mx-auto" />
            <h2 className="text-lg font-semibold text-[#E8E8E3]">Verifying your Gmail...</h2>
            <p className="text-xs text-[#737370]">Confirming your verification link with Supabase.</p>
          </>
        )}

        {status === "success" && (
          <>
            <CheckCircle2 className="h-9 w-9 text-emerald-400 mx-auto" />
            <h2 className="text-lg font-semibold text-[#E8E8E3]">Gmail Verified!</h2>
            <p className="text-xs text-[#737370]">Redirecting you to the Sentra AI dashboard...</p>
          </>
        )}

        {status === "error" && (
          <>
            <XCircle className="h-9 w-9 text-red-400 mx-auto" />
            <h2 className="text-lg font-semibold text-[#E8E8E3]">Verification Failed</h2>
            <p className="text-xs text-red-300">{errorMessage}</p>
            <Link to="/login" className="inline-block pt-2">
              <Button variant="primary" size="sm">
                Back to Sign In
              </Button>
            </Link>
          </>
        )}
      </div>
    </div>
  );
};

export default AuthCallback;
