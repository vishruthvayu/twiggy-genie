"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError("");
    const res = await fetch("/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) });
    const data = await res.json();
    setLoading(false);
    if (!res.ok) {
      setError(data?.error?.message ?? "Login failed");
      return;
    }
    router.push("/chat");
  }

  return (
    <main style={{ maxWidth: 420, margin: "64px auto", padding: 20 }}>
      <h1>Log in</h1>
      <form onSubmit={submit} style={{ display: "grid", gap: 12 }}>
        <input placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} style={{ padding: 12, borderRadius: 8, border: "1px solid #ccc" }} />
        <input placeholder="Password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} style={{ padding: 12, borderRadius: 8, border: "1px solid #ccc" }} />
        {error && <p style={{ color: "#c00" }}>{error}</p>}
        <button disabled={loading} style={{ padding: 12, borderRadius: 8, border: 0, background: "#e23744", color: "#fff", fontWeight: 600 }}>{loading ? "Logging in..." : "Log in"}</button>
      </form>
      <p style={{ marginTop: 16 }}>
        No account? <Link href="/signup">Sign up</Link>
      </p>
      <p style={{ color: "#666", fontSize: 14 }}>
        Test login: <code>demo@twiggy.test</code> / <code>demo1234</code> (run <code>npm run seed</code> to create).
      </p>
    </main>
  );
}
