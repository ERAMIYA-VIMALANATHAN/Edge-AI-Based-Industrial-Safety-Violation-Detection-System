# Industrial Safety Violation Detection System

A real-time PPE (Personal Protective Equipment) compliance monitoring platform for construction and manufacturing worksites. Uses AI-powered computer vision to detect helmet and safety vest violations via live camera feeds.

## Project Gallery

<table>
  <tr>
    <td align="center"><img src="docs/images/live-detection.jpg" alt="Live safety detection demonstration" width="400"><br>Live detection demonstration</td>
    <td align="center"><img src="docs/images/team-award.jpeg" alt="Team at the award presentation" width="400"><br>Team award presentation</td>
  </tr>
  <tr>
    <td align="center"><img src="docs/images/hardware-prototype.jpg" alt="Hardware prototype on a breadboard" width="400"><br>Hardware prototype</td>
    <td align="center"><img src="docs/images/wearable-display.jpeg" alt="Wearable PPE status display" width="400"><br>Wearable PPE status display</td>
  </tr>
  <tr>
    <td align="center"><img src="docs/images/prototype-development.jpg" alt="Working on the hardware prototype" width="400"><br>Prototype development</td>
    <td align="center"><img src="docs/images/hardware-prototype-detail.jpeg" alt="Hardware prototype detail" width="400"><br>Hardware prototype detail</td>
  </tr>
</table>

## Features

- **Live PPE Detection** — In-browser TensorFlow.js (COCO-SSD + MobileNetV2) detects workers and classifies helmet/vest compliance in real time
- **Multi-camera Dashboard** — Live feeds with YOLO-style bounding boxes, violation overlays, and worker RFID assignment
- **Real-time Alerts** — WebSocket-powered push notifications + TTS voice alerts on violations
- **Worker Management** — RFID-tracked worker profiles with compliance rates
- **Safety Zones** — Polygon-defined hazard/safe/restricted zones per camera
- **IoT Sensors** — Temperature, gas, humidity, CO₂ monitoring with safe/warning/critical thresholds
- **Reports & Analytics** — Compliance trends, zone violation heatmaps, worker violation breakdowns
- **Warning Logs** — Timestamped audit trail of every detected violation

## Tech Stack

### Frontend
| Tech | Role |
|---|---|
| React 19 + TypeScript | UI framework |
| Vite 6 | Build tool |
| Tailwind CSS v4 | Styling |
| TensorFlow.js + COCO-SSD | In-browser ML inference |
| TanStack Query v5 | Data fetching |
| Recharts | Analytics charts |
| Wouter | Client-side routing |
| WebSocket (native) | Real-time updates |

### Backend
| Tech | Role |
|---|---|
| Node.js + Express | REST API server |
| TypeScript + tsx | Language + hot reload |
| ws | WebSocket server |
| Zod | Schema validation |
| Pino | Structured logging |

### ML Training
| Tech | Role |
|---|---|
| PyTorch + torchvision | Model training |
| MobileNetV2 | Transfer learning base |
| ONNX | Cross-platform export |

## Project Structure

```
mlb/
├── frontend/          # React SPA (in-browser AI detection)
├── backend/           # Express REST + WebSocket API
├── GearedorNot/       # PPE training dataset
│   ├── Wearing Safety Gear/
│   └── Not Wearing Safety Gear/
├── train_model.py     # PyTorch training script
├── model_output/      # Trained model artifacts (generated)
└── package.json       # Root workspace config
```

## Getting Started

### Prerequisites
- Node.js 18+
- Python 3.13+ (for model training, via WSL on Windows)

### Install & Run

```bash
# Install all dependencies
npm install

# Start backend (port 8080)
cd backend && npm run dev

# Start frontend (port 3000)
cd frontend && npm run dev
```

Open **http://localhost:3000**

### Train the PPE Classifier (WSL on Windows)

```bash
# In WSL terminal
python3 -m venv /mnt/c/mlb/venv
source /mnt/c/mlb/venv/bin/activate
pip install torch torchvision pillow numpy

cd /mnt/c/mlb
python3 train_model.py
```

Trained model saved to `model_output/`:
- `ppe_classifier.pth` — PyTorch weights
- `ppe_classifier_full.pt` — Full model
- `ppe_classifier.onnx` — ONNX (cross-platform)
- `metadata.json` — Class names, accuracy

## Dataset

**GearedorNot/** — 356 labeled images, 2 classes:
- `Wearing Safety Gear` — 161 images (helmets + vests)
- `Not Wearing Safety Gear` — 195 images

## API

Full OpenAPI spec: [`backend/openapi.yaml`](backend/openapi.yaml)

Key endpoints:
```
GET  /api/dashboard/summary
GET  /api/cameras
GET  /api/workers
GET  /api/alerts
GET  /api/sensors/live
WS   /ws
```

## Default Login

```
Username: admin
Password: admin123
```
