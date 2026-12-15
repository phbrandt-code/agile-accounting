import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { post, api } from "./api";

const isMobile = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

/**
 * Länk som startar BankID-appen på samma enhet. BankID rekommenderar https-länken
 * på mobiler och bankid:/// på datorer. redirect=null betyder att appen inte ska
 * öppna någon sida efteråt; användaren går själv tillbaka till webbläsaren.
 */
const autoStartLink = (token: string) =>
  isMobile() ? `https://app.bankid.com/?autostarttoken=${token}&redirect=null` : `bankid:///?autostarttoken=${token}&redirect=null`;

/**
 * Inloggning med BankID.
 * Dator: animerad QR-kod som hämtas från servern varje sekund.
 * Mobil: knapp som öppnar BankID-appen på samma enhet.
 */
export function Login({ onLogin }: { onLogin: () => void }) {
  const [orderRef, setOrderRef] = useState<string | null>(null);
  const [autoStart, setAutoStart] = useState<string | null>(null);
  const [mode, setMode] = useState<string>("");
  const [message, setMessage] = useState<string>("");
  const [error, setError] = useState<string>("");
  const canvas = useRef<HTMLCanvasElement>(null);

  async function start(sameDevice: boolean) {
    setError("");
    setMessage("Startar BankID …");
    try {
      const r = await post<{ orderRef: string; autoStartToken: string; mode: string }>("/auth/bankid/start");
      setOrderRef(r.orderRef);
      setAutoStart(sameDevice ? r.autoStartToken : null);
      setMode(r.mode);
      if (sameDevice && r.mode !== "mock") {
        window.location.href = autoStartLink(r.autoStartToken);
      }
    } catch (e) {
      setError((e as Error).message);
      setMessage("");
    }
  }

  async function cancel() {
    if (orderRef) await post("/auth/bankid/cancel", { orderRef }).catch(() => undefined);
    setOrderRef(null);
    setMessage("");
  }

  // QR-koden byts varje sekund.
  useEffect(() => {
    if (!orderRef || autoStart) return;
    let stop = false;
    const tick = async () => {
      try {
        const { qr } = await api<{ qr: string }>(`/auth/bankid/qr/${orderRef}`);
        if (!stop && canvas.current) await QRCode.toCanvas(canvas.current, qr, { width: 220, margin: 1 });
      } catch {
        /* inloggningen kan redan vara klar */
      }
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [orderRef, autoStart]);

  // Fråga servern om status varannan sekund.
  useEffect(() => {
    if (!orderRef) return;
    let stop = false;
    const poll = async () => {
      while (!stop) {
        await new Promise((r) => setTimeout(r, 2000));
        if (stop) return;
        try {
          const r = await post<{ status: string; message?: string }>("/auth/bankid/collect", { orderRef });
          if (r.status === "complete") return onLogin();
          if (r.status === "failed") {
            setError(r.message ?? "Inloggningen misslyckades");
            setOrderRef(null);
            return;
          }
          setMessage(r.message ?? "");
        } catch (e) {
          setError((e as Error).message);
          setOrderRef(null);
          return;
        }
      }
    };
    poll();
    return () => {
      stop = true;
    };
  }, [orderRef, onLogin]);

  return (
    <main className="login">
      <h1>AgileAccounting</h1>
      <p className="muted">Bokföring för enskild firma</p>
      {!orderRef ? (
        <div className="stack">
          {isMobile() ? (
            <>
              <button className="primary" onClick={() => start(true)}>Logga in med BankID på den här enheten</button>
              <button onClick={() => start(false)}>BankID på annan enhet</button>
            </>
          ) : (
            <>
              <button className="primary" onClick={() => start(false)}>Logga in med BankID</button>
              <button onClick={() => start(true)}>BankID på den här datorn</button>
            </>
          )}
        </div>
      ) : (
        <div className="stack center">
          {!autoStart && <canvas ref={canvas} aria-label="QR-kod för BankID" />}
          {!autoStart && <p>Öppna BankID-appen och skanna QR-koden.</p>}
          {autoStart && mode !== "mock" && (
            <a className="button primary" href={autoStartLink(autoStart)}>Öppna BankID</a>
          )}
          <p aria-live="polite">{message}</p>
          {mode === "mock" && <p className="muted">Låtsasläge: inloggningen godkänns automatiskt efter några sekunder.</p>}
          {mode === "test" && <p className="muted">BankID:s testmiljö: använd ett test-BankID, inte ditt riktiga.</p>}
          <button onClick={cancel}>Avbryt</button>
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </main>
  );
}
