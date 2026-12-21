"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

export default function SignupPage() {
  const router = useRouter();
  const [form, setForm] = useState({ email: "", password: "", name: "", city: "Bengaluru", address: "", diet: "veg", allergens: "", budget: 500 });
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError("");
    const res = await fetch("/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...form,
        allergens: form.allergens.split(",").map((s) => s.trim()).filter(Boolean),
        budget: Number(form.budget),
      }),
    });
    const data = await res.json();
    setLoading(false);
    if (!res.ok) {
      setError(data?.error?.message ?? "Signup failed");
      return;
    }
    router.push("/chat");
  }

  const inputStyle = { padding: 10, borderRadius: 8, border: "1px solid #ccc" };
  return (
    <main style={{ maxWidth: 480, margin: "40px auto", padding: 20 }}>
      <h1>Sign up</h1>
      <form onSubmit={submit} style={{ display: "grid", gap: 10 }}>
        <input placeholder="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} style={inputStyle} />
        <input placeholder="Email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} style={inputStyle} />
        <input placeholder="Password (6+ chars)" type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} style={inputStyle} />
        <select value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} style={inputStyle}>
          {["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"].map((c) => <option key={c}>{c}</option>)}
        </select>
        <input placeholder="Delivery address" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} style={inputStyle} />
        <select value={form.diet} onChange={(e) => setForm({ ...form, diet: e.target.value })} style={inputStyle}>
          <option value="veg">Veg</option>
          <option value="jain">Jain</option>
          <option value="eggetarian">Eggetarian</option>
          <option value="nonveg">Non-veg</option>
        </select>
        <input placeholder="Allergens (comma separated: peanut, dairy...)" value={form.allergens} onChange={(e) => setForm({ ...form, allergens: e.target.value })} style={inputStyle} />
        <input placeholder="Default budget (₹)" type="number" value={form.budget} onChange={(e) => setForm({ ...form, budget: Number(e.target.value) })} style={inputStyle} />
        {error && <p style={{ color: "#c00" }}>{error}</p>}
        <button disabled={loading} style={{ padding: 12, borderRadius: 8, border: 0, background: "#e23744", color: "#fff", fontWeight: 600 }}>{loading ? "Creating..." : "Create account"}</button>
      </form>
      <p style={{ marginTop: 16 }}>Already have an account? <Link href="/login">Log in</Link></p>
    </main>
  );
}
