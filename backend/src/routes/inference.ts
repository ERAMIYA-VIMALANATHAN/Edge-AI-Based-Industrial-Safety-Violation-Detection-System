import { Router } from "express";
import http from "http";

const router = Router();

const INFERENCE_API_KEY = process.env.INFERENCE_API_KEY ?? "ISV-INFERENCE-2026-INTERNAL";

function proxyToInference(path: string, req: any, res: any) {
  const body = JSON.stringify(req.body);
  const options: http.RequestOptions = {
    hostname: "localhost",
    port: 5001,
    path,
    method: "POST",
    headers: {
      "Content-Type":    "application/json",
      "Content-Length":  Buffer.byteLength(body),
      "X-Inference-Key": INFERENCE_API_KEY,
    },
  };
  const proxyReq = http.request(options, proxyRes => {
    let data = "";
    proxyRes.on("data", chunk => (data += chunk));
    proxyRes.on("end", () => {
      try { res.status(proxyRes.statusCode ?? 200).json(JSON.parse(data)); }
      catch { res.status(500).json({ error: "Invalid response from inference server" }); }
    });
  });
  proxyReq.on("error", () => {
    res.status(503).json({
      error: "Inference server offline",
      hint: "Run: .\\venv_infer\\Scripts\\activate && python inference_server.py",
    });
  });
  proxyReq.setTimeout(10000, () => { proxyReq.destroy(); res.status(504).json({ error: "Inference server timed out" }); });
  proxyReq.write(body);
  proxyReq.end();
}

// Single-image inference  (app.ts already mounts router under /api — no /api prefix here)
router.post("/model-inference", (req, res) => proxyToInference("/predict", req, res));

// Batch inference — multiple person crops in one forward pass (used by live camera)
router.post("/model-inference-batch", (req, res) => proxyToInference("/predict-batch", req, res));

export default router;
