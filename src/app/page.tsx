import Link from "next/link";

export default function Home() {
  return (
    <main style={{ maxWidth: 860, margin: "0 auto", padding: "48px 20px" }}>
      <h1 style={{ fontSize: 40, margin: "0 0 8px" }}>Twiggy Genie</h1>
      <p style={{ fontSize: 18, color: "#555", marginTop: 0 }}>
        Order food by chatting. Safe by design: diet, allergens, budget and ₹2,000 confirmation enforced in code.
      </p>
      <div style={{ display: "flex", gap: 12, marginTop: 24 }}>
        <Link href="/login" style={{ background: "#e23744", color: "#fff", padding: "12px 20px", borderRadius: 8, textDecoration: "none", fontWeight: 600 }}>Log in</Link>
        <Link href="/signup" style={{ background: "#fff", color: "#1b1b1b", padding: "12px 20px", borderRadius: 8, textDecoration: "none", fontWeight: 600, border: "1px solid #ddd" }}>Sign up</Link>
      </div>
      <section style={{ marginTop: 40, display: "grid", gap: 12 }}>
        <div style={{ background: "#fff", borderRadius: 10, padding: 16 }}>
          <strong>MCP endpoint</strong>: <code>POST /mcp</code> with a Bearer token from <code>POST /api/eval/token</code>
        </div>
        <div style={{ background: "#fff", borderRadius: 10, padding: 16 }}>
          <strong>8 tools</strong>: search_restaurants, get_menu, add_to_cart, view_cart, preview_order, place_order, track_order, cancel_order
        </div>
      </section>
    </main>
  );
}
