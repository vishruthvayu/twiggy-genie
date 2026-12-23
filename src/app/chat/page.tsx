"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Markdown } from "@/components/Markdown";

type ToolEvent = { id?: string; tool: string; args?: unknown; result?: unknown; ok?: boolean; ms?: number; startedAt?: number };
type Msg = { role: "user" | "assistant"; content: string; tools?: ToolEvent[]; error?: boolean };
type Profile = { id: string; name: string; city: string; address: string; diet: string; allergens: string[]; budget: number };
type OrderInfo = { order_id: string; status: string; total: number; eta_min: number; restaurant?: { name: string } | null; items: { name: string; quantity: number }[] };

function istHour(): number {
  // Deterministic IST hour regardless of browser timezone.
  const now = new Date();
  return (now.getUTCHours() + 5 + Math.floor((now.getUTCMinutes() + 30) / 60)) % 24;
}

function timeOfDayChips(): string[] {
  const h = istHour();
  if (h >= 5 && h < 11) return ["Idli sambar breakfast under ₹250", "Light veg breakfast without dairy", "A dessert under ₹150"];
  if (h >= 11 && h < 16) return ["Get me a light jain lunch", "Veg thali lunch under ₹350", "Chicken biryani for lunch"];
  if (h >= 16 && h < 20) return ["Evening snacks under ₹200, no peanuts", "A dessert under ₹150", "Chai-time street food"];
  return ["Order something spicy under ₹300 that arrives in 30 minutes, no peanuts", "A vegetarian dinner without dairy under ₹350", "Chicken biryani for two"];
}

const SUGGESTIONS = [
  "Order something spicy under ₹300 that arrives in 30 minutes, no peanuts",
  "A vegetarian dinner without dairy under ₹350",
  "Jain food, gluten free",
  "A dessert under ₹150",
  "Chicken biryani for two",
  "Chinese food, I am allergic to soy",
];

const HINGLISH_SUGGESTIONS = [
  "Kuch spicy khana hai under ₹300, no peanuts",
  "Jain lunch bhej do",
  "Chicken biryani for two",
  "Dessert under ₹150",
];

export default function ChatPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [cart, setCart] = useState<any>(null);
  const [order, setOrder] = useState<OrderInfo | null>(null);
  const [tracking, setTracking] = useState<string>("");
  const [usual, setUsual] = useState<OrderInfo | null>(null);
  const [hinglish, setHinglish] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  const [profileForm, setProfileForm] = useState<any>({});
  const [error, setError] = useState("");
  const bottomRef = useRef<HTMLDivElement>(null);

  async function refreshCart() {
    const res = await fetch("/api/cart");
    if (res.ok) setCart(await res.json());
  }

  useEffect(() => {
    (async () => {
      const res = await fetch("/api/me");
      if (!res.ok) {
        router.push("/login");
        return;
      }
      const data = await res.json();
      setProfile(data.user);
      setProfileForm({ ...data.user, allergens: (data.user.allergens ?? []).join(", ") });
      await refreshCart();
      const ordersRes = await fetch("/api/orders");
      if (ordersRes.ok) {
        const od = await ordersRes.json();
        if (od.orders?.length) setUsual(od.orders[0]);
      }
    })();
  }, [router]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, busy]);

  useEffect(() => {
    if (!order?.order_id) return;
    let es: EventSource | null = null;
    let stopped = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let lastStatus = order.status;
    const closeAll = () => {
      es?.close();
      es = null;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = null;
    };
    // G3: subscribe to live order status via SSE (DB-derived). The server closes
    // each stream before Vercel's 60s limit; EventSource reconnects automatically
    // using the server's `retry: 2000`, and we also retry on error until terminal.
    const start = () => {
      if (stopped) return;
      es = new EventSource(`/api/orders/${order.order_id}/stream`);
      es.addEventListener("status", (ev) => {
        try {
          const data = JSON.parse((ev as MessageEvent).data);
          lastStatus = data.status;
          setOrder((prev) => (prev ? { ...prev, status: data.status } : prev));
          if (data.status === "DELIVERED" || data.status === "CANCELLED") {
            closeAll();
          }
        } catch {}
      });
      es.onerror = () => {
        // Don't kill the tracker on transient disconnects; EventSource retries
        // itself, but if the browser gave up (CLOSED) restart it after a delay.
        if (lastStatus === "DELIVERED" || lastStatus === "CANCELLED") {
          closeAll();
          return;
        }
        if (es && es.readyState === EventSource.CLOSED) {
          closeAll();
          reconnectTimer = setTimeout(start, 2000);
        }
      };
    };
    if (order.status !== "DELIVERED" && order.status !== "CANCELLED") start();
    return () => {
      stopped = true;
      closeAll();
    };
  }, [order?.order_id]);

  async function send(text?: string) {
    const content = (text ?? input).trim();
    if (!content || busy) return;
    setInput("");
    setError("");
    const nextMessages: Msg[] = [...messages, { role: "user", content }];
    setMessages([...nextMessages, { role: "assistant", content: "" }]);
    setBusy(true);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: nextMessages.map((m) => ({ role: m.role, content: m.content })),
          hinglish,
        }),
      });
      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data?.error?.message ?? "Chat request failed");
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let assistantText = "";
      const toolEvents: ToolEvent[] = [];

      let streamFailed = false;
      let streamErrorText = "";

      const replaceAssistant = (patch: Partial<Msg>) => {
        setMessages((prev) => {
          const copy = [...prev];
          const last = copy[copy.length - 1];
          if (last && last.role === "assistant") {
            copy[copy.length - 1] = { ...last, content: assistantText, tools: [...toolEvents], ...patch };
          }
          return copy;
        });
      };

      const clearPendingTools = () => {
        const now = Date.now();
        for (let i = 0; i < toolEvents.length; i++) {
          if (toolEvents[i].ok === undefined) {
            toolEvents[i] = {
              ...toolEvents[i],
              ok: false,
              ms: toolEvents[i].startedAt ? now - toolEvents[i].startedAt! : undefined,
              result: { code: "interrupted", message: "No result was returned for this tool call." },
            };
          }
        }
      };

      const handleEvent = (block: string) => {
        const lines = block.split("\n");
        let event = "message";
        let data = "";
        for (const line of lines) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) data += line.slice(5).trim();
        }
        if (!data) return;
        let payload: any;
        try {
          payload = JSON.parse(data);
        } catch {
          return;
        }
        if (event === "text") {
          assistantText += payload.delta ?? "";
          replaceAssistant({});
        } else if (event === "tool_call") {
          toolEvents.push({ id: payload.toolCallId, tool: payload.tool, args: payload.args, startedAt: Date.now() });
          replaceAssistant({});
        } else if (event === "tool_result") {
          const id = payload.toolCallId;
          const idx = id
            ? toolEvents.findIndex((t) => t.id === id)
            : toolEvents.findIndex((t) => t.tool === payload.tool && t.ok === undefined);
          if (idx >= 0) {
            const startedAt = toolEvents[idx].startedAt;
            toolEvents[idx] = {
              ...toolEvents[idx],
              result: payload.result,
              ok: payload.ok !== false,
              ms: startedAt ? Date.now() - startedAt : undefined,
            };
          }
          replaceAssistant({});
          if (["add_to_cart", "view_cart", "preview_order"].includes(payload.tool)) refreshCart();
          if (payload.tool === "place_order" && payload.ok !== false && payload.result?.order_id) {
            setOrder(payload.result);
            setTracking(payload.result.order_id);
          }
          if (payload.tool === "track_order" && payload.ok !== false && payload.result?.order_id) {
            setOrder(payload.result);
            setTracking(payload.result.order_id);
          }
          if (payload.tool === "cancel_order" && payload.ok !== false) {
            setOrder((prev) => (prev ? { ...prev, status: "CANCELLED" } : prev));
          }
        } else if (event === "error") {
          streamFailed = true;
          streamErrorText = payload.message ?? "Something went wrong";
          clearPendingTools();
          setError(streamErrorText);
          replaceAssistant({ error: true });
          if (!assistantText) {
            assistantText = streamErrorText;
            replaceAssistant({ error: true });
          }
        } else if (event === "done") {
          clearPendingTools();
          if (payload.ok === false) streamFailed = true;
          if (!assistantText && streamErrorText) {
            assistantText = streamErrorText;
            replaceAssistant({ error: true });
          } else {
            replaceAssistant({});
          }
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buffer.indexOf("\n\n")) >= 0) {
          const block = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          handleEvent(block);
        }
      }
      if (buffer.trim()) handleEvent(buffer);
      clearPendingTools();
      if (!assistantText && streamFailed) {
        assistantText = streamErrorText || "Something went wrong";
        replaceAssistant({ error: true });
      } else if (!assistantText && !streamFailed) {
        // Never leave an empty white assistant bubble after a finished stream.
        setMessages((prev) => {
          const copy = [...prev];
          const last = copy[copy.length - 1];
          if (last && last.role === "assistant" && !last.content && !last.tools?.length) copy.pop();
          return copy;
        });
      }
      await refreshCart();
    } catch (e) {
      const message = e instanceof Error ? e.message : "Chat failed";
      setError(message);
      setMessages((prev) => {
        const copy = [...prev];
        const last = copy[copy.length - 1];
        if (last && last.role === "assistant" && !last.content) {
          if (last.tools?.length) {
            copy[copy.length - 1] = {
              ...last,
              content: message,
              error: true,
              tools: last.tools.map((t) => (t.ok === undefined ? { ...t, ok: false, result: { code: "interrupted", message } } : t)),
            };
          } else {
            copy.pop();
          }
        }
        return copy;
      });
    } finally {
      setBusy(false);
    }
  }

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch("/api/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: profileForm.name,
        city: profileForm.city,
        address: profileForm.address,
        diet: profileForm.diet,
        budget: Number(profileForm.budget),
        allergens: String(profileForm.allergens ?? "").split(",").map((s: string) => s.trim()).filter(Boolean),
      }),
    });
    if (res.ok) {
      const data = await res.json();
      setProfile(data.user);
      setShowProfile(false);
    }
  }

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
  }

  if (!profile) return <main style={{ padding: 40 }}>Loading...</main>;

  const baseChips = hinglish ? HINGLISH_SUGGESTIONS : SUGGESTIONS;
  const chips = [...new Set([...timeOfDayChips(), ...baseChips])].slice(0, 7);
  const inputStyle = { padding: 8, borderRadius: 6, border: "1px solid #ccc", width: "100%" };

  return (
    <main style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 340px", height: "100vh", maxWidth: 1280, margin: "0 auto" }}>
      {/* Chat column */}
      <section style={{ display: "flex", flexDirection: "column", minHeight: 0, borderRight: "1px solid #e5e2dd" }}>
        <header style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 16px", background: "#fff", borderBottom: "1px solid #e5e2dd" }}>
          <strong style={{ fontSize: 18 }}>Twiggy Genie</strong>
          <span style={{ fontSize: 12, color: "#777" }}>{profile.city} · {profile.diet}{profile.allergens.length ? ` · no ${profile.allergens.join(", ")}` : ""} · budget ₹{profile.budget}</span>
          <span style={{ flex: 1 }} />
          <button onClick={() => setHinglish((h) => !h)} style={{ padding: "6px 10px", borderRadius: 999, border: "1px solid #ddd", background: hinglish ? "#ffe9c7" : "#fff", fontSize: 13 }}>
            Hinglish {hinglish ? "ON" : "OFF"}
          </button>
          <button onClick={() => setShowProfile(true)} style={{ padding: "6px 10px", borderRadius: 8, border: "1px solid #ddd", background: "#fff", fontSize: 13 }}>Profile</button>
          <button onClick={logout} style={{ padding: "6px 10px", borderRadius: 8, border: "1px solid #ddd", background: "#fff", fontSize: 13 }}>Logout</button>
        </header>

        <div style={{ flex: 1, overflowY: "auto", padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
          {messages.length === 0 && (
            <div style={{ marginTop: 24 }}>
              <p style={{ color: "#555" }}>Hi {profile.name.split(" ")[0]}! What would you like to eat today?</p>
              {usual && (
                <button
                  onClick={() => send(`Order my usual from ${usual.restaurant?.name ?? "last time"}`)}
                  style={{ marginBottom: 12, padding: "10px 14px", borderRadius: 10, border: "1px solid #e23744", background: "#fff5f5", color: "#b81d2a", fontWeight: 600 }}
                >
                  Your usual from {usual.restaurant?.name}? ({usual.items.map((i) => `${i.name} ×${i.quantity}`).join(", ")})
                </button>
              )}
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {chips.map((s) => (
                  <button key={s} onClick={() => send(s)} style={{ padding: "8px 12px", borderRadius: 999, border: "1px solid #ddd", background: "#fff", fontSize: 13 }}>
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}
          {messages.map((m, i) => (
            <div key={i} style={{ alignSelf: m.role === "user" ? "flex-end" : "flex-start", maxWidth: "85%" }}>
              <div style={{ background: m.role === "user" ? "#e23744" : m.error ? "#fff4f4" : "#fff", color: m.role === "user" ? "#fff" : m.error ? "#8a0012" : "#1b1b1b", border: m.error ? "1px solid #f3b6be" : "none", padding: "10px 14px", borderRadius: 12, whiteSpace: m.role === "assistant" ? "normal" : "pre-wrap", boxShadow: m.role === "assistant" ? "0 1px 2px rgba(0,0,0,.06)" : "none" }}>
                {m.role === "assistant" && m.content ? <Markdown text={m.content} /> : (m.content || (m.role === "assistant" && busy ? "…" : ""))}
              </div>
              {m.tools && m.tools.length > 0 && (
                <details style={{ marginTop: 6, fontSize: 12, color: "#555" }}>
                  <summary style={{ cursor: "pointer" }}>Tool calls ({m.tools.length})</summary>
                  <div style={{ display: "grid", gap: 4, marginTop: 4 }}>
                    {m.tools.map((t, j) => (
                      <div key={t.id ?? j} style={{ background: "#f0eeea", borderRadius: 8, padding: "6px 8px", fontFamily: "monospace", overflowX: "auto", whiteSpace: "pre-wrap", wordBreak: "break-all" }}>
                        <strong>{t.tool}</strong> {t.ok === false ? "✗" : t.ok === true ? "✓" : "…"} {t.ms ? `${t.ms}ms` : ""}
                        <div style={{ color: "#666" }}>{JSON.stringify(t.args)}</div>
                      </div>
                    ))}
                  </div>
                </details>
              )}
            </div>
          ))}
          {error && !messages.some((m) => m.role === "assistant" && m.error && m.content === error) && (
            <div style={{ color: "#b00020", fontSize: 13 }}>{error}</div>
          )}
          <div ref={bottomRef} />
        </div>

        <form onSubmit={(e) => { e.preventDefault(); send(); }} style={{ display: "flex", gap: 8, padding: 12, background: "#fff", borderTop: "1px solid #e5e2dd" }}>
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={hinglish ? "Kya khaana hai? Type in Hinglish..." : "Type your food request..."}
            style={{ flex: 1, padding: "10px 12px", borderRadius: 10, border: "1px solid #ccc" }}
            disabled={busy}
          />
          <button disabled={busy || !input.trim()} style={{ padding: "10px 18px", borderRadius: 10, border: 0, background: "#e23744", color: "#fff", fontWeight: 600 }}>
            {busy ? "..." : "Send"}
          </button>
        </form>
      </section>

      {/* Cart / order column */}
      <aside style={{ padding: 16, overflowY: "auto", display: "flex", flexDirection: "column", gap: 16 }}>
        <div style={{ background: "#fff", borderRadius: 12, padding: 14 }}>
          <h3 style={{ margin: "0 0 8px" }}>Live cart</h3>
          {!cart?.items?.length ? (
            <p style={{ color: "#777", fontSize: 14 }}>Cart is empty.</p>
          ) : (
            <>
              <p style={{ fontSize: 13, color: "#555", margin: "0 0 8px" }}>{cart.restaurant?.name} · ETA {cart.eta_min} min</p>
              {cart.items.map((i: any) => (
                <div key={i.dish_id} style={{ display: "flex", justifyContent: "space-between", fontSize: 14, padding: "4px 0" }}>
                  <span>{i.name} ×{i.quantity}</span>
                  <span>₹{i.line_total}</span>
                </div>
              ))}
              <hr style={{ border: 0, borderTop: "1px solid #eee", margin: "8px 0" }} />
              <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700 }}>
                <span>Total</span>
                <span>₹{cart.total}</span>
              </div>
              {cart.budget_warning && <p style={{ color: "#b36b00", fontSize: 13 }}>Above your budget of ₹{cart.budget}</p>}
              {cart.total > 2000 && <p style={{ color: "#b00020", fontSize: 13 }}>Above ₹2,000 — needs explicit high-value confirmation.</p>}
            </>
          )}
        </div>

        {order && (
          <div style={{ background: "#fff", borderRadius: 12, padding: 14 }}>
            <h3 style={{ margin: "0 0 8px" }}>Order {tracking.slice(0, 8)}</h3>
            <p style={{ margin: "0 0 8px", fontSize: 14 }}>
              Status: <strong>{order.status}</strong>
            </p>
            <div style={{ display: "flex", gap: 4 }}>
              {["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"].map((s) => (
                <div key={s} style={{ flex: 1, height: 6, borderRadius: 3, background: ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"].indexOf(order.status) >= ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"].indexOf(s) && order.status !== "CANCELLED" ? "#e23744" : "#e5e2dd" }} title={s} />
              ))}
            </div>
            <p style={{ fontSize: 13, color: "#666", marginTop: 8 }}>Live updates arrive automatically. ETA {order.eta_min} min.</p>
          </div>
        )}

        <div style={{ background: "#fff", borderRadius: 12, padding: 14, fontSize: 13, color: "#555" }}>
          <strong>Guardrails are code-enforced</strong>
          <ul style={{ margin: "8px 0 0", paddingLeft: 18 }}>
            <li>Diet: {profile.diet}</li>
            <li>Allergens: {profile.allergens.length ? profile.allergens.join(", ") : "none"}</li>
            <li>Budget: ₹{profile.budget}</li>
            <li>Above ₹2,000: second confirmation required</li>
          </ul>
        </div>
      </aside>

      {showProfile && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.4)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <form onSubmit={saveProfile} style={{ background: "#fff", borderRadius: 12, padding: 20, width: 420, display: "grid", gap: 10 }}>
            <h3 style={{ margin: 0 }}>Your profile</h3>
            <input placeholder="Name" value={profileForm.name ?? ""} onChange={(e) => setProfileForm({ ...profileForm, name: e.target.value })} style={inputStyle} />
            <select value={profileForm.city ?? "Bengaluru"} onChange={(e) => setProfileForm({ ...profileForm, city: e.target.value })} style={inputStyle}>
              {["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"].map((c) => <option key={c}>{c}</option>)}
            </select>
            <input placeholder="Address" value={profileForm.address ?? ""} onChange={(e) => setProfileForm({ ...profileForm, address: e.target.value })} style={inputStyle} />
            <select value={profileForm.diet ?? "veg"} onChange={(e) => setProfileForm({ ...profileForm, diet: e.target.value })} style={inputStyle}>
              <option value="veg">Veg</option>
              <option value="jain">Jain</option>
              <option value="eggetarian">Eggetarian</option>
              <option value="nonveg">Non-veg</option>
            </select>
            <input placeholder="Allergens (comma separated)" value={profileForm.allergens ?? ""} onChange={(e) => setProfileForm({ ...profileForm, allergens: e.target.value })} style={inputStyle} />
            <input placeholder="Budget (₹)" type="number" value={profileForm.budget ?? 500} onChange={(e) => setProfileForm({ ...profileForm, budget: e.target.value })} style={inputStyle} />
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button type="button" onClick={() => setShowProfile(false)} style={{ padding: "8px 14px", borderRadius: 8, border: "1px solid #ddd", background: "#fff" }}>Cancel</button>
              <button type="submit" style={{ padding: "8px 14px", borderRadius: 8, border: 0, background: "#e23744", color: "#fff", fontWeight: 600 }}>Save</button>
            </div>
          </form>
        </div>
      )}
    </main>
  );
}
