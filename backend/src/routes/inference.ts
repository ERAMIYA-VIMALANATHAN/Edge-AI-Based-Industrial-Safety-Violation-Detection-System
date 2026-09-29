import { Router } from "express";
import http from "http";

const router = Router();

// Proxy to Python inference server running on port 5001 (WSL)
router.post("/api/model-inference", (req, res) => {
  const body = JSON.stringify(req.body);

  const options: http.RequestOptions = {
    hostname: "localhost",
    port: 5001,
    path: "/predict",
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(body),
    },
  };

  const proxyReq = http.request(options, proxyRes => {
    let data = "";
    proxyRes.on("data", chunk => (data += chunk));
    proxyRes.on("end", () => {
      try {
        res.status(proxyRes.statusCode ?? 200).json(JSON.parse(data));
      } catch {
        res.status(500).json({ error: "Invalid response from inference server" });
      }
    });
  });

  proxyReq.on("error", () => {
    res.status(503).json({
      error: "Inference server offline",
      hint: "In WSL run: source /mnt/c/mlb/venv/bin/activate && python /mnt/c/mlb/inference_server.py",
    });
  });

  proxyReq.setTimeout(10000, () => {
    proxyReq.destroy();
    res.status(504).json({ error: "Inference server timed out" });
  });

  proxyReq.write(body);
  proxyReq.end();
});

export default router;
