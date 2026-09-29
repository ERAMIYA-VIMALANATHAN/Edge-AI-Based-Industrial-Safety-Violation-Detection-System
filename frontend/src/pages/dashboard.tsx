import React, { useEffect, useRef, useState, useCallback } from "react";
import {
  useGetDashboardSummary,
  useGetLiveFeed,
  useGetActiveAlerts,
  useGetLiveSensorData,
  useListWorkers,
  LiveCameraFeed,
  SensorReading,
  getGetDashboardSummaryQueryKey,
  getGetLiveFeedQueryKey,
  getGetActiveAlertsQueryKey,
  getGetLiveSensorDataQueryKey,
  getListWorkersQueryKey,
} from "@workspace/api-client-react";
import {
  AlertTriangle, HardHat, ShieldAlert, Thermometer,
  Users, Wind, Droplets, Camera, Maximize2, X, Loader2, Activity, Video, VideoOff,
} from "lucide-react";
import { useWebSocket } from "../hooks/use-websocket";
import { useTTSAlert } from "../hooks/use-tts-alert";
import { format } from "date-fns";
import { useCameraMedia } from "../context/camera-video-context";
import { useLocalWarningLogs } from "../context/local-warning-logs-context";
import { useNotifications } from "../context/notification-context";
import { detectPPE, detectPPEFast, fetchModelResultsBatch, drawDetections, type PersonDetection } from "../lib/ppe-detection";
import { getDetectionModel } from "../lib/detection-model";
import { Dialog, DialogContent } from "@/components/ui/dialog";

const SENSOR_ICONS: Record<string, React.ElementType> = {
  temperature: Thermometer, gas: Wind, humidity: Droplets, co2: Wind,
};

const ZONE_NAMES = ["Welding Zone A", "Assembly Bay", "Chemical Storage", "Maintenance Area"];

function StatCard({ title, value, icon: Icon, color, suffix = "" }: {
  title: string; value: string | number; icon: React.ElementType; color: string; suffix?: string;
}) {
  return (
    <div className="bg-slate-900 border border-slate-800 p-4 rounded-lg flex items-center justify-between shadow-lg relative overflow-hidden">
      <div className={`absolute top-0 right-0 w-16 h-16 bg-${color}-500/10 rounded-bl-full -mr-8 -mt-8`} />
      <div>
        <p className="text-xs text-slate-400 font-semibold uppercase tracking-wider mb-1">{title}</p>
        <div className="text-2xl font-bold text-white font-mono flex items-baseline">
          {value}<span className="text-sm text-slate-500 ml-1">{suffix}</span>
        </div>
      </div>
      <div className={`p-3 rounded-md bg-${color}-500/10 text-${color}-500`}>
        <Icon size={24} />
      </div>
    </div>
  );
}

// ─── Video detection feed ──────────────────────────────────────────────────

function VideoDetectionFeed({
  feed, videoUrl, workerRefs, onViolations, expanded, onExpandToggle,
}: {
  feed: LiveCameraFeed;
  videoUrl: string;
  workerRefs: { rfidId: string; name: string }[];
  onViolations: (dets: PersonDetection[]) => void;
  expanded?: boolean;
  onExpandToggle?: () => void;
}) {
  const videoRef   = useRef<HTMLVideoElement>(null);
  const canvasRef  = useRef<HTMLCanvasElement>(null);
  const activeRef  = useRef(true);
  const lastLogRef = useRef(0);
  const [status, setStatus]   = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [dims,   setDims]     = useState({ w: 640, h: 360 });
  const [boxes,  setBoxes]    = useState<PersonDetection[]>([]);

  const workerRefsRef = useRef(workerRefs);
  useEffect(() => { workerRefsRef.current = workerRefs; }, [workerRefs]);

  useEffect(() => {
    activeRef.current = true;
    setStatus("loading");
    const tidRef = { current: undefined as ReturnType<typeof setTimeout> | undefined };

    getDetectionModel()
      .then(() => {
        if (!activeRef.current) return;
        setStatus("ready");

        async function loop() {
          if (!activeRef.current) return;
          const video  = videoRef.current;
          const canvas = canvasRef.current;
          if (video && canvas && !video.paused && !video.ended && video.readyState >= 2) {
            try {
              const dets = await detectPPE(video, workerRefsRef.current);
              if (!activeRef.current) return;
              const ctx = canvas.getContext("2d");
              if (ctx) drawDetections(ctx, dets, canvas.width, canvas.height);
              setBoxes(dets);
              const violations = dets.filter(d => !d.hasHelmet || !d.hasVest);
              if (violations.length > 0 && Date.now() - lastLogRef.current > 10000) {
                lastLogRef.current = Date.now();
                onViolations(violations);
              }
            } catch { /* frame error */ }
          }
          if (activeRef.current) tidRef.current = setTimeout(loop, 600);
        }
        loop();
      })
      .catch(() => setStatus("error"));

    return () => { activeRef.current = false; clearTimeout(tidRef.current); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoUrl]);

  const violations = boxes.filter(b => !b.hasHelmet || !b.hasVest);

  return (
    <div className={`bg-slate-900 border border-slate-800 rounded-lg overflow-hidden flex flex-col relative ${expanded ? "h-full" : ""}`}>
      {/* Header */}
      <div className="flex justify-between items-center px-3 py-2 border-b border-slate-800 bg-slate-950 shrink-0">
        <div className="flex items-center gap-2">
          <Camera size={14} className="text-slate-400" />
          <span className="text-xs font-mono text-slate-300 font-bold uppercase">{feed.cameraName}</span>
          {status === "loading" && <Loader2 size={11} className="text-amber-500 animate-spin" />}
          {status === "ready" && (
            <span className="text-[9px] text-green-400 font-mono bg-green-500/10 px-1.5 py-0.5 rounded uppercase">AI ACTIVE</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1.5">
            <div className="w-2 h-2 rounded-full bg-green-500 animate-pulse" />
            <span className="text-[10px] uppercase text-slate-400 font-mono tracking-wider">LIVE</span>
          </div>
          {onExpandToggle && (
            <button onClick={onExpandToggle} className="text-slate-500 hover:text-white transition-colors ml-1">
              {expanded ? <X size={13} /> : <Maximize2 size={13} />}
            </button>
          )}
        </div>
      </div>

      {/* Video + canvas overlay */}
      <div className="relative flex-1 bg-black overflow-hidden" style={{ minHeight: expanded ? 420 : 190 }}>
        <video
          ref={videoRef}
          src={videoUrl}
          autoPlay loop muted playsInline
          onLoadedMetadata={() => {
            const v = videoRef.current;
            if (v) setDims({ w: v.videoWidth || 640, h: v.videoHeight || 360 });
          }}
          className="w-full h-full object-contain"
          style={{ display: "block" }}
        />
        <canvas
          ref={canvasRef}
          width={dims.w} height={dims.h}
          className="absolute inset-0 w-full h-full object-contain pointer-events-none"
        />
        {/* Overlay badges */}
        <div className="absolute bottom-2 left-2 flex gap-1.5 pointer-events-none">
          {violations.length > 0 && (
            <span className="text-[9px] uppercase bg-red-500/85 text-white px-2 py-0.5 rounded font-mono font-bold animate-pulse">
              {violations.length} VIOLATION{violations.length > 1 ? "S" : ""}
            </span>
          )}
          {boxes.length > 0 && (
            <span className="text-[9px] uppercase bg-slate-900/85 text-slate-300 px-2 py-0.5 rounded font-mono">
              {boxes.length} DETECTED
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Mock canvas feed (no video uploaded) ─────────────────────────────────

function MockFeed({ feed }: { feed: LiveCameraFeed }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#1e293b";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = "#334155"; ctx.lineWidth = 1;
    for (let i = 0; i < canvas.width;  i += 40) { ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, canvas.height); ctx.stroke(); }
    for (let i = 0; i < canvas.height; i += 40) { ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(canvas.width, i); ctx.stroke(); }
    ctx.fillStyle = "#94a3b8"; ctx.font = "12px monospace";
    ctx.fillText(format(new Date(), "yyyy-MM-dd HH:mm:ss") + " REC ●", 10, 20);
    ctx.fillText("CAM: " + feed.cameraName, 10, 36);
    feed.detections?.forEach(det => {
      const isViolation  = !det.hasHelmet || !det.hasVest || !det.hasMask;
      const isCritical   = det.inHazardZone && isViolation;
      const strokeColor  = isCritical ? "#ef4444" : isViolation ? "#f59e0b" : "#22c55e";
      ctx.strokeStyle = strokeColor; ctx.lineWidth = 2;
      ctx.strokeRect(det.x, det.y, det.width, det.height);
      ctx.fillStyle = strokeColor;
      const lbl = `ID:${det.trackId} ${det.workerName || "UNKNOWN"}`;
      ctx.fillRect(det.x, det.y - 20, ctx.measureText(lbl).width + 8, 20);
      ctx.fillStyle = "#0f172a"; ctx.font = "10px monospace";
      ctx.fillText(lbl, det.x + 4, det.y - 6);
    });
  }, [feed]);

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-lg overflow-hidden flex flex-col">
      <div className="flex justify-between items-center px-3 py-2 border-b border-slate-800 bg-slate-950">
        <div className="flex items-center gap-2">
          <Camera size={14} className="text-slate-400" />
          <span className="text-xs font-mono text-slate-300 font-bold uppercase">{feed.cameraName}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <div className={`w-2 h-2 rounded-full ${feed.status === "online" ? "bg-green-500 animate-pulse" : feed.status === "warning" ? "bg-amber-500" : "bg-red-500"}`} />
          <span className="text-[10px] uppercase text-slate-400 font-mono tracking-wider">{feed.status}</span>
        </div>
      </div>
      <div className="relative aspect-video bg-black w-full overflow-hidden">
        <canvas ref={canvasRef} width={feed.frameWidth || 640} height={feed.frameHeight || 360} className="w-full h-full object-contain" />
      </div>
      <p className="text-[9px] text-slate-600 font-mono text-center py-1 uppercase tracking-wider">
        Upload a video or photo via Cameras to enable AI detection
      </p>
    </div>
  );
}

// ─── Static photo feed ─────────────────────────────────────────────────────

function PhotoFeed({ feed, photoUrl, detections }: { feed: LiveCameraFeed; photoUrl: string; detections: PersonDetection[] }) {
  const imgRef    = useRef<HTMLImageElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const paintBoxes = useCallback(() => {
    const img    = imgRef.current;
    const canvas = canvasRef.current;
    if (!img || !canvas || !img.naturalWidth || !img.clientWidth) return;

    const scaleX = img.clientWidth  / img.naturalWidth;
    const scaleY = img.clientHeight / img.naturalHeight;

    canvas.width  = img.clientWidth;
    canvas.height = img.clientHeight;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const scaled = detections.map(d => ({
      ...d,
      bbox: [d.bbox[0] * scaleX, d.bbox[1] * scaleY, d.bbox[2] * scaleX, d.bbox[3] * scaleY] as [number, number, number, number],
    }));
    drawDetections(ctx, scaled, canvas.width, canvas.height);
  }, [detections]);

  useEffect(() => {
    if (imgRef.current?.complete) paintBoxes();
  }, [paintBoxes]);

  const violations = detections.filter(d => !d.hasHelmet || !d.hasVest);

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-lg overflow-hidden flex flex-col">
      <div className="flex justify-between items-center px-3 py-2 border-b border-slate-800 bg-slate-950">
        <div className="flex items-center gap-2">
          <Camera size={14} className="text-slate-400" />
          <span className="text-xs font-mono text-slate-300 font-bold uppercase">{feed.cameraName}</span>
          <span className="text-[9px] bg-blue-500/20 text-blue-400 border border-blue-500/30 px-1.5 py-0.5 rounded font-mono uppercase">PHOTO</span>
        </div>
        {violations.length > 0 && (
          <span className="text-[9px] bg-red-500/20 text-red-400 border border-red-500/30 px-2 py-0.5 rounded font-mono font-bold animate-pulse uppercase">
            {violations.length} VIOLATION{violations.length > 1 ? "S" : ""}
          </span>
        )}
      </div>
      <div className="relative bg-slate-950">
        <img
          ref={imgRef}
          src={photoUrl}
          alt="PPE analysis"
          onLoad={paintBoxes}
          style={{ display: "block", width: "100%", height: "auto" }}
        />
        <canvas
          ref={canvasRef}
          style={{ position: "absolute", top: 0, left: 0, width: "100%", height: "100%", pointerEvents: "none" }}
        />
      </div>
    </div>
  );
}

// ─── Go Live Camera ────────────────────────────────────────────────────────

function GoLiveCamera({
  camName,
  onClose,
  sensors = [],
  workerRefs = [],
}: {
  camName: string;
  onClose: () => void;
  sensors?: SensorReading[];
  workerRefs?: { rfidId: string; name: string }[];
}) {
  const videoRef      = useRef<HTMLVideoElement>(null);
  const canvasRef     = useRef<HTMLCanvasElement>(null);
  const activeRef     = useRef(true);
  const streamRef     = useRef<MediaStream | null>(null);
  const fastTidRef    = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const modelTidRef   = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const wRefsRef      = useRef(workerRefs);
  const modelCacheRef    = useRef<Array<{ wearing: boolean; confidence: number } | null>>([]);
  const boxesRef         = useRef<PersonDetection[]>([]);
  const modelRunningRef  = useRef(false); // prevents overlapping model loop iterations

  const isSecureContext = window.isSecureContext ||
    window.location.hostname === "localhost" ||
    window.location.hostname === "127.0.0.1";

  const [status,  setStatus]  = useState<"requesting" | "live" | "error" | "insecure">(
    isSecureContext ? "requesting" : "insecure"
  );
  const [aiReady, setAiReady] = useState(false);
  const [dims,    setDims]    = useState({ w: 640, h: 480 });
  const [boxes,   setBoxes]   = useState<PersonDetection[]>([]);

  useEffect(() => { wRefsRef.current = workerRefs; }, [workerRefs]);

  useEffect(() => {
    if (!isSecureContext) return;
    activeRef.current = true;

    if (!navigator.mediaDevices?.getUserMedia) {
      setStatus("insecure");
      return;
    }

    navigator.mediaDevices
      .getUserMedia({ video: { width: 1280, height: 720 } })
      .then(stream => {
        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        video.onloadedmetadata = () => {
          setDims({ w: video.videoWidth || 640, h: video.videoHeight || 480 });
          setStatus("live");

          // ── Fast loop (500ms): COCO-SSD + colour + cached model ─────────
          // Never waits for HTTP — draws boxes immediately every frame.
          async function fastLoop() {
            if (!activeRef.current) return;
            const canvas = canvasRef.current;
            if (video && canvas && !video.paused && video.readyState >= 2) {
              try {
                const dets = await detectPPEFast(video, wRefsRef.current, modelCacheRef.current);
                if (!activeRef.current) return;
                const ctx = canvas.getContext("2d");
                if (ctx) drawDetections(ctx, dets, canvas.width, canvas.height);
                boxesRef.current = dets;
                setBoxes(dets);
              } catch { /* frame skip */ }
            }
            if (activeRef.current) fastTidRef.current = setTimeout(fastLoop, 500);
          }

          // ── Model loop (2000ms): batch inference → updates cache ────────
          // Runs in background, never blocks the fast loop.
          // modelRunningRef guards against overlapping iterations on slow CPU.
          async function modelLoop() {
            if (!activeRef.current) return;
            if (!modelRunningRef.current) {
              modelRunningRef.current = true;
              const current = boxesRef.current;
              if (current.length > 0 && video && video.readyState >= 2) {
                try {
                  const results = await fetchModelResultsBatch(video, current.map(b => b.bbox));
                  if (activeRef.current) modelCacheRef.current = results;
                } catch { /* skip */ }
              }
              modelRunningRef.current = false;
            }
            if (activeRef.current) modelTidRef.current = setTimeout(modelLoop, 2000);
          }

          getDetectionModel()
            .then(() => {
              setAiReady(true);
              fastLoop();
              modelLoop();
            })
            .catch(() => setStatus("error"));
        };
      })
      .catch(() => setStatus("error"));

    return () => {
      activeRef.current = false;
      clearTimeout(fastTidRef.current);
      clearTimeout(modelTidRef.current);
      streamRef.current?.getTracks().forEach(t => t.stop());
    };
  }, []);

  const violations = boxes.filter(b => !b.hasHelmet || !b.hasVest);
  const noHelmet   = boxes.filter(b => !b.hasHelmet).length;
  const noVest     = boxes.filter(b => !b.hasVest).length;
  const compliant  = boxes.filter(b => b.hasHelmet && b.hasVest).length;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950 flex flex-col">
      {/* Header */}
      <div className="flex items-center justify-between px-6 py-3 border-b border-slate-800 bg-slate-900 shrink-0">
        <div className="flex items-center gap-3">
          {status === "live" && (
            <span className="relative flex h-3 w-3 shrink-0">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-3 w-3 bg-red-500" />
            </span>
          )}
          <span className="text-sm font-mono font-bold text-white uppercase tracking-wider">
            Live Detection · {camName}
          </span>
          {status === "live" && (
            <span className="text-[9px] bg-green-500/20 text-green-400 border border-green-500/30 px-2 py-0.5 rounded font-mono uppercase">
              Device Camera Active
            </span>
          )}
          {status === "requesting" && (
            <span className="text-[9px] bg-amber-500/20 text-amber-400 border border-amber-500/30 px-2 py-0.5 rounded font-mono uppercase animate-pulse">
              Requesting Access…
            </span>
          )}
        </div>
        <button
          onClick={onClose}
          className="text-slate-400 hover:text-white transition-colors p-1.5 rounded hover:bg-slate-800"
        >
          <X size={20} />
        </button>
      </div>

      {/* Body */}
      <div className="flex flex-1 overflow-hidden">
        {/* Camera feed */}
        <div className="flex-1 relative bg-black min-w-0">
          {status === "requesting" && (
            <div className="absolute inset-0 flex flex-col items-center justify-center text-slate-400 font-mono gap-3">
              <Loader2 size={36} className="animate-spin text-amber-500" />
              <span className="text-sm uppercase tracking-wider">Requesting camera access…</span>
              <span className="text-[10px] text-slate-600 uppercase tracking-widest">
                Your browser will ask for permission
              </span>
            </div>
          )}
          {status === "error" && (
            <div className="absolute inset-0 flex flex-col items-center justify-center text-red-400 font-mono gap-3">
              <VideoOff size={36} />
              <span className="text-sm uppercase tracking-wider">Camera access denied or unavailable</span>
              <button
                onClick={onClose}
                className="mt-2 text-xs text-slate-400 hover:text-white uppercase tracking-wider border border-slate-700 px-4 py-2 rounded transition-colors"
              >
                Close
              </button>
            </div>
          )}
          {status === "insecure" && (
            <div className="absolute inset-0 flex flex-col items-center justify-center font-mono gap-4 px-8 text-center">
              <div className="w-14 h-14 rounded-full bg-amber-500/10 border border-amber-500/30 flex items-center justify-center">
                <VideoOff size={28} className="text-amber-500" />
              </div>
              <div>
                <p className="text-amber-400 font-bold uppercase tracking-wider mb-2">
                  Camera Blocked — HTTP Not Allowed
                </p>
                <p className="text-slate-400 text-xs leading-relaxed">
                  Browsers block camera access on plain <span className="text-amber-400 font-bold">HTTP</span>.
                  Go Live only works on <span className="text-green-400 font-bold">HTTPS</span> or <span className="text-green-400 font-bold">localhost</span>.
                </p>
              </div>
              <div className="bg-slate-900 border border-slate-700 rounded-lg p-4 text-left text-xs text-slate-400 space-y-2 max-w-sm w-full">
                <p className="text-slate-300 font-bold uppercase tracking-widest text-[9px] mb-3">Fix Options</p>
                <p>
                  <span className="text-amber-400 font-bold">Option 1 (Easy):</span>{" "}
                  Run <span className="text-green-400 font-mono bg-slate-800 px-1 rounded">npx ngrok http 3000</span> on the host PC — share the <span className="text-green-400">https://</span> ngrok URL instead.
                </p>
                <p>
                  <span className="text-amber-400 font-bold">Option 2:</span>{" "}
                  Use Go Live only from <span className="text-green-400 font-mono bg-slate-800 px-1 rounded">localhost:3000</span> on the host machine.
                </p>
              </div>
              <button
                onClick={onClose}
                className="text-xs text-slate-500 hover:text-white uppercase tracking-wider transition-colors"
              >
                Close
              </button>
            </div>
          )}
          <video
            ref={videoRef}
            autoPlay playsInline muted
            className="w-full h-full object-contain"
            style={{ display: status === "requesting" ? "none" : "block" }}
          />
          <canvas
            ref={canvasRef}
            width={dims.w} height={dims.h}
            className="absolute inset-0 w-full h-full object-contain pointer-events-none"
          />
          {/* Bottom overlay badges */}
          {status === "live" && (
            <div className="absolute bottom-4 left-4 flex gap-2 pointer-events-none flex-wrap">
              <span className="text-[10px] bg-slate-900/90 text-slate-300 px-2.5 py-1 rounded font-mono border border-slate-700">
                {boxes.length} PERSON{boxes.length !== 1 ? "S" : ""} DETECTED
              </span>
              {violations.length > 0 && (
                <span className="text-[10px] bg-red-500/90 text-white px-2.5 py-1 rounded font-mono font-bold animate-pulse">
                  {violations.length} PPE VIOLATION{violations.length > 1 ? "S" : ""}
                </span>
              )}
              {violations.length === 0 && boxes.length > 0 && (
                <span className="text-[10px] bg-green-600/90 text-white px-2.5 py-1 rounded font-mono font-bold">
                  ALL PPE COMPLIANT ✓
                </span>
              )}
            </div>
          )}
        </div>

        {/* Right sidebar */}
        <div className="w-72 xl:w-80 shrink-0 border-l border-slate-800 bg-slate-900 overflow-y-auto flex flex-col custom-scrollbar">

          {/* Detection Stats */}
          <div className="p-4 border-b border-slate-800">
            <div className="flex items-center justify-between mb-3">
              <div className="text-[9px] font-mono uppercase tracking-widest text-slate-500">
                Live Detection Stats
              </div>
              {status === "live" && !aiReady && (
                <span className="flex items-center gap-1 text-[9px] text-amber-400 font-mono uppercase animate-pulse">
                  <Loader2 size={9} className="animate-spin" /> AI Loading…
                </span>
              )}
              {status === "live" && aiReady && (
                <span className="text-[9px] text-green-400 font-mono uppercase">AI Active</span>
              )}
            </div>

            {!aiReady && status === "live" ? (
              <div className="bg-slate-950 border border-slate-800 rounded p-4 text-center space-y-2">
                <Loader2 size={20} className="animate-spin text-amber-500 mx-auto" />
                <p className="text-[10px] font-mono text-slate-500 uppercase tracking-wider">
                  Loading TF.js model…
                </p>
                <p className="text-[9px] font-mono text-slate-600">First load may take 10–30s</p>
              </div>
            ) : (
            <div className="grid grid-cols-2 gap-2">
              <div className="bg-slate-950 border border-slate-800 rounded p-3 text-center">
                <div className="text-3xl font-mono font-bold text-white">{boxes.length}</div>
                <div className="text-[9px] text-slate-500 uppercase tracking-widest mt-1">Persons</div>
              </div>
              <div className={`bg-slate-950 border rounded p-3 text-center transition-colors ${
                compliant === boxes.length && boxes.length > 0
                  ? "border-green-500/40"
                  : "border-slate-800"
              }`}>
                <div className={`text-3xl font-mono font-bold transition-colors ${
                  compliant === boxes.length && boxes.length > 0 ? "text-green-400" : "text-slate-500"
                }`}>{compliant}</div>
                <div className="text-[9px] text-slate-500 uppercase tracking-widest mt-1">Compliant</div>
              </div>
              <div className={`bg-slate-950 border rounded p-3 text-center transition-colors ${
                noHelmet > 0 ? "border-red-500/40 bg-red-500/5" : "border-slate-800"
              }`}>
                <div className={`text-3xl font-mono font-bold transition-colors ${
                  noHelmet > 0 ? "text-red-400" : "text-slate-500"
                }`}>{noHelmet}</div>
                <div className="text-[9px] text-slate-500 uppercase tracking-widest mt-1">No Helmet</div>
              </div>
              <div className={`bg-slate-950 border rounded p-3 text-center transition-colors ${
                noVest > 0 ? "border-red-500/40 bg-red-500/5" : "border-slate-800"
              }`}>
                <div className={`text-3xl font-mono font-bold transition-colors ${
                  noVest > 0 ? "text-red-400" : "text-slate-500"
                }`}>{noVest}</div>
                <div className="text-[9px] text-slate-500 uppercase tracking-widest mt-1">No Vest</div>
              </div>
            </div>
            )}
            {aiReady && boxes.length === 0 && (
              <p className="text-[9px] font-mono text-slate-600 text-center mt-3 uppercase tracking-wider">
                Step back — full body view improves detection
              </p>
            )}
          </div>

          {/* Per-person list */}
          {boxes.length > 0 && (
            <div className="p-4 border-b border-slate-800">
              <div className="text-[9px] font-mono uppercase tracking-widest text-slate-500 mb-3">
                Detected Persons
              </div>
              <div className="space-y-2">
                {boxes.map((b, i) => {
                  const ok = b.hasHelmet && b.hasVest;
                  return (
                    <div
                      key={i}
                      className={`text-[10px] font-mono rounded p-2.5 border ${
                        ok ? "bg-green-500/5 border-green-500/20" : "bg-red-500/5 border-red-500/30"
                      }`}
                    >
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-white font-bold truncate max-w-[110px]">{b.assignedName}</span>
                        <span className={`text-[9px] px-1.5 py-0.5 rounded font-bold shrink-0 ${
                          ok ? "bg-green-500/20 text-green-400" : "bg-red-500/20 text-red-400 animate-pulse"
                        }`}>
                          {ok ? "OK" : "VIOLATION"}
                        </span>
                      </div>
                      <div className="text-slate-500 mb-1.5 text-[9px]">{b.assignedRfid}</div>
                      <div className="flex gap-2">
                        <span className={`text-[9px] px-1.5 py-0.5 rounded font-bold ${
                          b.hasHelmet ? "bg-green-500/10 text-green-400" : "bg-red-500/10 text-red-400"
                        }`}>
                          H:{b.hasHelmet ? "✓" : "✗"} {b.helmetConf}%
                        </span>
                        <span className={`text-[9px] px-1.5 py-0.5 rounded font-bold ${
                          b.hasVest ? "bg-green-500/10 text-green-400" : "bg-red-500/10 text-red-400"
                        }`}>
                          V:{b.hasVest ? "✓" : "✗"} {b.vestConf}%
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Sensor Telemetry */}
          <div className="p-4 flex-1">
            <div className="text-[9px] font-mono uppercase tracking-widest text-slate-500 mb-3">
              Sensor Telemetry
            </div>
            {sensors.length === 0 ? (
              <div className="space-y-2">
                {["Temperature", "Gas Level", "Humidity", "CO₂"].map(name => (
                  <div key={name} className="bg-slate-950 border border-slate-800 rounded p-3">
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-[10px] font-mono text-slate-500 uppercase tracking-wider">{name}</span>
                      <span className="w-1.5 h-1.5 rounded-full bg-slate-700" />
                    </div>
                    <div className="text-2xl font-mono font-bold text-slate-700">—</div>
                    <div className="text-[9px] text-slate-700 font-mono uppercase mt-0.5">No data</div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="space-y-2">
                {sensors.slice(0, 4).map(sensor => {
                  const isCrit = sensor.status === "critical";
                  const isWarn = sensor.status === "warning";
                  const colorCls = isCrit ? "text-red-400" : isWarn ? "text-amber-400" : "text-green-400";
                  const borderCls = isCrit
                    ? "border-red-500/30 bg-red-500/5"
                    : isWarn ? "border-amber-500/30 bg-amber-500/5"
                    : "border-green-500/20 bg-green-500/5";
                  const dotCls = isCrit ? "bg-red-500 animate-pulse" : isWarn ? "bg-amber-500" : "bg-green-500";
                  const Icon = SENSOR_ICONS[sensor.type] || Activity;
                  return (
                    <div key={sensor.sensorId} className={`rounded p-3 border bg-slate-950 ${borderCls}`}>
                      <div className="flex items-center justify-between mb-1.5">
                        <div className="flex items-center gap-1.5">
                          <Icon size={12} className={colorCls} />
                          <span className="text-[10px] font-mono text-slate-400 uppercase tracking-wider truncate">
                            {sensor.name}
                          </span>
                        </div>
                        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotCls}`} />
                      </div>
                      <div className={`text-2xl font-mono font-bold ${colorCls}`}>
                        {sensor.value.toFixed(1)}
                        <span className="text-xs ml-0.5 text-slate-500">{sensor.unit}</span>
                      </div>
                      <div className={`text-[9px] font-mono font-bold uppercase mt-0.5 ${colorCls}`}>
                        {sensor.status}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Status bar */}
      {status === "live" && (
        <div className="px-6 py-2.5 bg-slate-950 border-t border-slate-800 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-5 text-xs font-mono text-slate-400">
            {!aiReady ? (
              <span className="flex items-center gap-2 text-amber-400 animate-pulse">
                <Loader2 size={11} className="animate-spin" />
                Loading AI model — detection will start shortly…
              </span>
            ) : (
              <>
                <span>{boxes.length} person{boxes.length !== 1 ? "s" : ""} in frame</span>
                <span className={`font-bold ${violations.length > 0 ? "text-red-400" : boxes.length > 0 ? "text-green-400" : "text-slate-500"}`}>
                  {violations.length > 0
                    ? `${violations.length} PPE violation${violations.length > 1 ? "s" : ""} detected`
                    : boxes.length > 0 ? "All PPE compliant ✓" : "No persons detected — ensure full body is visible"}
                </span>
              </>
            )}
          </div>
          <span className="text-[9px] text-slate-600 font-mono uppercase tracking-wider">
            TF.js · COCO-SSD · minScore 0.10
          </span>
        </div>
      )}
    </div>
  );
}

// ─── Dashboard ─────────────────────────────────────────────────────────────

export default function Dashboard() {
  const { data: summary,  isLoading: loadingSummary } = useGetDashboardSummary({ query: { refetchInterval: 5000, queryKey: getGetDashboardSummaryQueryKey() } });
  const { data: feeds,    isLoading: loadingFeeds }   = useGetLiveFeed({ query: { refetchInterval: 3000, queryKey: getGetLiveFeedQueryKey() } });
  const { data: alerts }                              = useGetActiveAlerts({ query: { refetchInterval: 3000, queryKey: getGetActiveAlertsQueryKey() } });
  const { data: sensors }                             = useGetLiveSensorData({ query: { refetchInterval: 5000, queryKey: getGetLiveSensorDataQueryKey() } });
  const { data: workers = [] }                        = useListWorkers();

  const { media }          = useCameraMedia();
  const { addLog }         = useLocalWarningLogs();
  const { addNotification } = useNotifications();

  useWebSocket();
  useTTSAlert(alerts);

  const [expandedCam,  setExpandedCam]  = useState<string | null>(null);
  const [liveCamera,   setLiveCamera]   = useState<{ id: string; name: string } | null>(null);

  const workerRefs = workers.map(w => ({ rfidId: w.rfidId, name: w.name }));

  const handleViolations = useCallback((feed: LiveCameraFeed, dets: PersonDetection[]) => {
    const now = new Date().toISOString();
    dets.forEach(d => {
      const missing: string[] = [];
      if (!d.hasHelmet) missing.push("Helmet");
      if (!d.hasVest)   missing.push("Safety Vest");

      const voiceText = `Alert. ${d.assignedName}, ${d.assignedRfid}. PPE violation on ${feed.cameraName}. Missing: ${missing.join(" and ")}. Please wear required equipment immediately.`;

      addLog({
        timestamp: now,
        cameraId: feed.cameraId, cameraName: feed.cameraName,
        zoneName: ZONE_NAMES[Math.floor(Math.random() * ZONE_NAMES.length)],
        trackId: `TRK-${Math.floor(Math.random() * 900) + 100}`,
        rfidId: d.assignedRfid, workerName: d.assignedName,
        missingPPE: missing, alertStatus: "active",
      });

      addNotification({
        timestamp: now,
        cameraId: feed.cameraId, cameraName: feed.cameraName,
        workerName: d.assignedName, rfidId: d.assignedRfid,
        missingPPE: missing, voiceText,
      });

      if ("speechSynthesis" in window) {
        const utt = new SpeechSynthesisUtterance(voiceText);
        utt.lang = "en-US"; utt.rate = 1.05;
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(utt);
      }
    });
  }, [addLog, addNotification]);

  if (loadingSummary || loadingFeeds) {
    return <div className="p-6 text-slate-400 font-mono animate-pulse">Initializing Command Center...</div>;
  }

  const expandedFeed = feeds?.find(f => f.cameraId === expandedCam);

  return (
    <div className="p-6 max-w-[1600px] mx-auto space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between mb-6 border-b border-slate-800 pb-4">
        <div>
          <h1 className="text-2xl font-bold text-white tracking-tight uppercase font-mono">Control Center</h1>
          <p className="text-sm text-slate-400 uppercase tracking-widest mt-1">Live Factory Overview · Industry Safety Violation Detection</p>
        </div>
        <div className="bg-slate-900 border border-slate-800 px-3 py-1.5 rounded flex items-center gap-2">
          <div className="w-2 h-2 bg-green-500 rounded-full animate-pulse" />
          <span className="text-xs text-slate-300 font-mono uppercase tracking-wider">System Live</span>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
        {/* Camera feeds */}
        <div className="lg:col-span-3 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {feeds?.map(feed => {
              const camMedia = media[feed.cameraId];

              const GoLiveBtn = (
                <button
                  onClick={() => setLiveCamera({ id: feed.cameraId, name: feed.cameraName })}
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded text-[10px] font-mono font-bold uppercase transition-colors bg-amber-500/10 text-amber-400 border border-amber-500/30 hover:bg-amber-500/20"
                >
                  <Video size={11} /> Go Live
                </button>
              );

              if (camMedia?.type === "video") {
                return (
                  <div key={feed.cameraId} className="space-y-1">
                    <div className="flex justify-end">{GoLiveBtn}</div>
                    <div className="cursor-pointer" onClick={() => setExpandedCam(feed.cameraId)}>
                      <VideoDetectionFeed
                        feed={feed}
                        videoUrl={camMedia.url}
                        workerRefs={workerRefs}
                        onViolations={dets => handleViolations(feed, dets)}
                        onExpandToggle={() => setExpandedCam(feed.cameraId)}
                      />
                      <p className="text-[10px] text-slate-500 font-mono text-center mt-1 uppercase tracking-wider">Click to expand</p>
                    </div>
                  </div>
                );
              }
              if (camMedia?.type === "photo") {
                return (
                  <div key={feed.cameraId} className="space-y-1">
                    <div className="flex justify-end">{GoLiveBtn}</div>
                    <PhotoFeed
                      feed={feed}
                      photoUrl={camMedia.url}
                      detections={camMedia.photoDetections || []}
                    />
                  </div>
                );
              }
              return (
                <div key={feed.cameraId} className="space-y-1">
                  <div className="flex justify-end">{GoLiveBtn}</div>
                  <MockFeed feed={feed} />
                </div>
              );
            })}
          </div>
        </div>

        {/* Right sidebar */}
        <div className="space-y-6">
          {/* Stats */}
          <div className="grid grid-cols-2 gap-4">
            <StatCard title="Active Workers"      value={summary?.currentWorkerCount || 0} icon={Users}       color="blue" />
            <StatCard title="Workers in Workspace" value={summary?.workersInHazardZone || 0} icon={AlertTriangle} color="red" />
            <StatCard title="Helmet %"            value={summary?.helmetCompliance || 0}    suffix="%" icon={HardHat}     color="green" />
            <StatCard title="Violations"          value={summary?.activeViolations || 0}    icon={ShieldAlert}  color="amber" />
          </div>

          {/* Active alerts */}
          <div className="bg-slate-900 border border-slate-800 rounded-lg overflow-hidden flex flex-col max-h-[380px]">
            <div className="px-4 py-3 border-b border-slate-800 bg-slate-950 flex justify-between items-center">
              <h3 className="text-xs font-semibold text-slate-300 uppercase tracking-wider">Active Alerts</h3>
              <span className="bg-red-500/20 text-red-400 text-[10px] px-2 py-0.5 rounded font-mono font-bold">{alerts?.length || 0}</span>
            </div>
            <div className="flex-1 overflow-y-auto p-2 space-y-2 custom-scrollbar">
              {alerts && alerts.length > 0 ? alerts.map(alert => (
                <div key={alert.id} className="bg-slate-950 border border-red-500/30 p-3 rounded text-sm relative overflow-hidden">
                  <div className="absolute left-0 top-0 bottom-0 w-1 bg-red-500" />
                  <div className="flex justify-between items-start mb-1">
                    <span className="font-bold text-red-400 font-mono">{alert.workerName}</span>
                    <span className="text-[10px] text-slate-500 font-mono">{format(new Date(alert.timestamp), "HH:mm:ss")}</span>
                  </div>
                  <p className="text-xs text-slate-300 mb-1">Zone: <span className="text-amber-500">{alert.zoneName}</span></p>
                  <div className="flex gap-1 flex-wrap mt-2">
                    {alert.missingPPE.map(ppe => (
                      <span key={ppe} className="text-[9px] uppercase bg-red-500/10 text-red-400 px-1.5 py-0.5 rounded font-mono border border-red-500/20">
                        Missing {ppe}
                      </span>
                    ))}
                  </div>
                </div>
              )) : (
                <div className="h-full flex items-center justify-center text-xs text-slate-500 uppercase font-mono py-8">No active alerts</div>
              )}
            </div>
          </div>

          {/* IoT Sensors */}
          <div className="bg-slate-900 border border-slate-800 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-800 bg-slate-950">
              <h3 className="text-xs font-semibold text-slate-300 uppercase tracking-wider">IoT Sensors</h3>
            </div>
            <div className="p-4 grid grid-cols-2 gap-4">
              {sensors?.slice(0, 4).map(sensor => {
                const Icon  = SENSOR_ICONS[sensor.type] || Activity;
                const isCrit = sensor.status === "critical";
                const isWarn = sensor.status === "warning";
                const color  = isCrit ? "text-red-500" : isWarn ? "text-amber-500" : "text-green-500";
                return (
                  <div key={sensor.sensorId} className="flex flex-col items-center p-3 border border-slate-800 rounded bg-slate-950 relative">
                    <div className={`absolute top-2 right-2 w-1.5 h-1.5 rounded-full ${isCrit ? "bg-red-500 animate-pulse" : isWarn ? "bg-amber-500" : "bg-green-500"}`} />
                    <Icon size={20} className={`mb-2 ${color}`} />
                    <div className="text-lg font-mono font-bold text-white leading-none mb-1">
                      {sensor.value.toFixed(1)}<span className="text-[10px] text-slate-500 ml-0.5">{sensor.unit}</span>
                    </div>
                    <div className="text-[10px] text-slate-400 uppercase tracking-widest font-semibold">{sensor.name}</div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Go Live modal */}
      {liveCamera && (
        <GoLiveCamera
          camName={liveCamera.name}
          onClose={() => setLiveCamera(null)}
          sensors={sensors || []}
          workerRefs={workerRefs}
        />
      )}

      {/* Expanded video modal */}
      {expandedFeed && expandedCam && media[expandedCam]?.type === "video" && (
        <Dialog open onOpenChange={() => setExpandedCam(null)}>
          <DialogContent className="bg-slate-950 border-slate-800 max-w-5xl w-full p-0 overflow-hidden">
            <div className="h-[80vh]">
              <VideoDetectionFeed
                feed={expandedFeed}
                videoUrl={media[expandedCam].url}
                workerRefs={workerRefs}
                onViolations={dets => handleViolations(expandedFeed, dets)}
                expanded
                onExpandToggle={() => setExpandedCam(null)}
              />
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
