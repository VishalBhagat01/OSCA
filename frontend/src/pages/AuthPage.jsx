import { useState } from "react";
import { useNavigate } from "react-router-dom";
import toast from "react-hot-toast";
import { Mail, Lock, User, KeyRound, ArrowRight, RefreshCw, ShieldCheck } from "lucide-react";

import authService from "../services/authService";
import { useAuth } from "../context/useAuth";
import Button from "../components/ui/Button";

export const AuthPage = () => {
  const navigate = useNavigate();
  const { applySession, allowedDomains } = useAuth();

  const [mode, setMode] = useState("login"); // "login" | "signup" | "verify"
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);

  const validateGmail = (value) => {
    const trimmed = value.trim().toLowerCase();
    const parts = trimmed.split("@");
    if (parts.length !== 2 || !allowedDomains.includes(parts[1])) {
      return `Please enter a valid ${allowedDomains.map((d) => `@${d}`).join(" or ")} address.`;
    }
    return null;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const emailError = validateGmail(email);
    if (emailError) {
      toast.error(emailError);
      return;
    }

    try {
      setLoading(true);
      if (mode === "signup") {
        if (password.length < 8) {
          toast.error("Password must be at least 8 characters.");
          return;
        }
        const res = await authService.signup({
          email: email.trim(),
          password,
          fullName: fullName.trim(),
        });
        if (res.session && res.user) {
          applySession(res.session, res.user);
          toast.success("Account verified and signed in!");
          navigate("/");
        } else {
          toast.success(res.message || "Verification email sent to your Gmail!");
          setMode("verify");
        }
      } else if (mode === "login") {
        const res = await authService.login({
          email: email.trim(),
          password,
        });
        applySession(res.session, res.user);
        toast.success("Signed in with verified Gmail!");
        navigate("/");
      } else if (mode === "verify") {
        if (!otpCode.trim()) {
          toast.error("Enter the verification code from your Gmail.");
          return;
        }
        const res = await authService.verifyEmail({
          email: email.trim(),
          token: otpCode.trim(),
          type: "signup",
        });
        if (res.session && res.user) {
          applySession(res.session, res.user);
          toast.success("Gmail verified and signed in!");
          navigate("/");
        } else {
          toast.success("Gmail verified! You can now sign in.");
          setMode("login");
        }
      }
    } catch (err) {
      const msg = err.response?.data?.message || "Authentication failed.";
      toast.error(msg);
      if (err.response?.status === 403 && msg.toLowerCase().includes("verified")) {
        setMode("verify");
      }
    } finally {
      setLoading(false);
    }
  };

  const handleResend = async () => {
    const emailError = validateGmail(email);
    if (emailError) {
      toast.error(emailError);
      return;
    }
    try {
      setResending(true);
      const res = await authService.resendVerification({ email: email.trim() });
      toast.success(res.message || "Verification email resent!");
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to resend verification email.");
    } finally {
      setResending(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0A0A0A] flex items-center justify-center px-4 py-12">
      <div className="w-full max-w-md space-y-6">
        <div className="text-center space-y-2">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-orange-500 text-white font-bold text-lg shadow-lg shadow-orange-950/40">
            S
          </div>
          <h1 className="text-2xl font-bold text-[#E8E8E3] tracking-tight">
            {mode === "signup"
              ? "Create Sentra AI Account"
              : mode === "verify"
              ? "Verify Your Gmail"
              : "Sign In to Sentra AI"}
          </h1>
          <p className="text-xs text-[#737370]">
            Secured with Supabase Gmail Email Verification
          </p>
        </div>

        <div className="rounded-2xl border border-white/8 bg-[#111111] p-6 space-y-5 shadow-2xl">
          {/* Mode Tabs */}
          <div className="grid grid-cols-3 gap-1 rounded-xl bg-[#0A0A0A] p-1 border border-white/6">
            {[
              { id: "login", label: "Sign In" },
              { id: "signup", label: "Sign Up" },
              { id: "verify", label: "Verify OTP" },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setMode(tab.id)}
                className={`rounded-lg py-1.5 text-xs font-medium transition ${
                  mode === tab.id
                    ? "bg-orange-500 text-white"
                    : "text-[#737370] hover:text-[#E8E8E3]"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === "signup" && (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[#A8A8A0]">Full Name (optional)</label>
                <div className="relative">
                  <User className="absolute left-3 top-2.5 h-4 w-4 text-[#525250]" />
                  <input
                    type="text"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Vishal Bhagat"
                    className="w-full rounded-xl border border-white/8 bg-[#0A0A0A] pl-9 pr-3 py-2 text-sm text-[#E8E8E3] placeholder-[#525250] outline-none focus:border-orange-500/50 transition"
                  />
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[#A8A8A0]">Gmail Address</label>
              <div className="relative">
                <Mail className="absolute left-3 top-2.5 h-4 w-4 text-[#525250]" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="yourname@gmail.com"
                  className="w-full rounded-xl border border-white/8 bg-[#0A0A0A] pl-9 pr-3 py-2 text-sm text-[#E8E8E3] placeholder-[#525250] outline-none focus:border-orange-500/50 transition"
                />
              </div>
            </div>

            {mode !== "verify" ? (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[#A8A8A0]">Password</label>
                <div className="relative">
                  <Lock className="absolute left-3 top-2.5 h-4 w-4 text-[#525250]" />
                  <input
                    type="password"
                    required
                    minLength={mode === "signup" ? 8 : 1}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={mode === "signup" ? "Minimum 8 characters" : "Enter your password"}
                    className="w-full rounded-xl border border-white/8 bg-[#0A0A0A] pl-9 pr-3 py-2 text-sm text-[#E8E8E3] placeholder-[#525250] outline-none focus:border-orange-500/50 transition"
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="rounded-xl border border-orange-500/20 bg-orange-500/5 p-3 text-xs text-[#A8A8A0] flex items-start gap-2.5">
                  <ShieldCheck className="h-4 w-4 text-orange-400 shrink-0 mt-0.5" />
                  <span>
                    Check your Gmail inbox for a Supabase verification link or 6-digit code.
                    Clicking the link verifies automatically, or paste the code below.
                  </span>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-[#A8A8A0]">Verification Code (OTP)</label>
                  <div className="relative">
                    <KeyRound className="absolute left-3 top-2.5 h-4 w-4 text-[#525250]" />
                    <input
                      type="text"
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value)}
                      placeholder="123456"
                      className="w-full rounded-xl border border-white/8 bg-[#0A0A0A] pl-9 pr-3 py-2 text-sm font-mono text-[#E8E8E3] placeholder-[#525250] outline-none focus:border-orange-500/50 transition"
                    />
                  </div>
                </div>
              </div>
            )}

            <Button
              type="submit"
              variant="primary"
              className="w-full justify-center"
              loading={loading}
              icon={ArrowRight}
            >
              {mode === "signup"
                ? "Sign Up & Send Gmail Verification"
                : mode === "verify"
                ? "Verify Gmail Code"
                : "Sign In"}
            </Button>
          </form>

          {mode === "verify" && (
            <div className="pt-2 border-t border-white/6 flex justify-center">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                icon={RefreshCw}
                loading={resending}
                onClick={handleResend}
              >
                Resend Verification Email
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default AuthPage;
