import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";

/** Camera view that reads one QR code (jsqr, in the browser, nothing is uploaded) and reports its text once. */
export default function QrScanner({ onScan }: { onScan: (text: string) => void }) {
  const t = useT();
  const video = useRef<HTMLVideoElement>(null);
  const [err, setErr] = useState("");
  const done = useRef(false);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer = 0;
    let stopped = false;
    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) return setErr(t("tk.scanNoCamera"));
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
      } catch {
        return setErr(t("tk.scanDenied"));
      }
      if (stopped) return stream.getTracks().forEach((x) => x.stop());
      const v = video.current!;
      v.srcObject = stream;
      v.setAttribute("playsinline", "true");
      await v.play().catch(() => {});
      // Ask for continuous autofocus where the phone supports it (helps with a QR on a screen).
      try { await stream.getVideoTracks()[0].applyConstraints({ advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet] }); } catch { /* not supported: fine */ }
      const { default: jsQR } = await import("jsqr");
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
      // The browser's own detector (Chrome/Android) is far more tolerant than jsQR; use it when it exists.
      const Native = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => { detect: (s: CanvasImageSource) => Promise<{ rawValue: string }[]> } }).BarcodeDetector;
      const native = Native ? new Native({ formats: ["qr_code"] }) : null;
      const finish = (text: string) => { done.current = true; onScan(text); };
      let busy = false;
      const tick = async () => {
        if (stopped || done.current) return;
        if (v.videoWidth && !busy) {
          busy = true;
          try {
            if (native) {
              const found = await native.detect(v).catch(() => []);
              if (found[0]?.rawValue) return finish(found[0].rawValue);
            }
            // Full frame at up to 1280 px, then the centre part enlarged (a small QR on a monitor has few pixels).
            const tries: [number, number, number, number][] = [
              [0, 0, v.videoWidth, v.videoHeight],
              [v.videoWidth * 0.2, v.videoHeight * 0.2, v.videoWidth * 0.6, v.videoHeight * 0.6],
            ];
            for (const [sx, sy, sw, sh] of tries) {
              const w = Math.min(1280, Math.round(sw));
              const h = Math.round((sh * w) / sw);
              canvas.width = w;
              canvas.height = h;
              ctx.drawImage(v, sx, sy, sw, sh, 0, 0, w, h);
              const hit = jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: "attemptBoth" });
              if (hit?.data) return finish(hit.data);
            }
          } finally { busy = false; }
        }
        timer = window.setTimeout(tick, 120);
      };
      tick();
    })();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((x) => x.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="scanbox">
      {err ? <p className="hint err">{err}</p> : <video ref={video} muted playsInline />}
      {!err && <p className="note center">{t("tk.scanAim")}</p>}
    </div>
  );
}
