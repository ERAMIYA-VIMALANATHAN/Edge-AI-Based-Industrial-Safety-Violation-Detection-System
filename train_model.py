#!/usr/bin/env python3
"""
PPE Safety Gear Binary Classifier — PyTorch Training Script
=============================================================
Python 3.13 compatible (TensorFlow does NOT support Python 3.13)

Dataset layout:
  GearedorNot/
    Wearing Safety Gear/      →  label 1  (compliant)
    Not Wearing Safety Gear/  →  label 0  (violation)

Install once:
  pip install torch torchvision pillow

Run:
  py train_model.py

Outputs → ./model_output/
  ppe_classifier.pth          — PyTorch state dict (recommended for re-loading)
  ppe_classifier_full.pt      — Full model (architecture + weights)
  ppe_classifier.onnx         — ONNX format (cross-platform / browser convertible)
  metadata.json               — class names, accuracy, input shape
  training_log.csv            — per-epoch metrics
"""

import os, sys, json, csv, shutil, pathlib
from datetime import datetime

# ── Dependency check ─────────────────────────────────────────────────────────
try:
    import torch
    import torch.nn as nn
    import torch.optim as optim
    from torch.optim.lr_scheduler import ReduceLROnPlateau
    from torchvision import datasets, transforms, models
    from torch.utils.data import DataLoader, random_split
    from PIL import Image
    import numpy as np
except ImportError as e:
    print(f"\n[ERROR] Missing package: {e}")
    print("Install with:  pip install torch torchvision pillow numpy")
    sys.exit(1)

# ── Paths ─────────────────────────────────────────────────────────────────────
BASE_DIR    = pathlib.Path(__file__).parent
DATASET_DIR = BASE_DIR / "GearedorNot"
OUTPUT_DIR  = BASE_DIR / "model_output"
OUTPUT_DIR.mkdir(exist_ok=True)

# ── Hyperparameters ───────────────────────────────────────────────────────────
IMG_SIZE      = 224
BATCH_SIZE    = 16
EPOCHS_HEAD   = 20      # Train classifier head only (backbone frozen)
EPOCHS_FINE   = 15      # Fine-tune whole network
LR_HEAD       = 1e-3
LR_FINE       = 1e-5
VAL_SPLIT     = 0.20
SEED          = 42
PATIENCE      = 8       # Early stopping patience
CLASS_NAMES   = ["Not Wearing Safety Gear", "Wearing Safety Gear"]

# ── Device ────────────────────────────────────────────────────────────────────
device = torch.device("cuda" if torch.cuda.is_available() else "cpu")

# ── Data transforms ───────────────────────────────────────────────────────────
train_transform = transforms.Compose([
    transforms.Resize((IMG_SIZE, IMG_SIZE)),
    transforms.RandomHorizontalFlip(),
    transforms.RandomRotation(15),
    transforms.ColorJitter(brightness=0.2, contrast=0.2, saturation=0.1),
    transforms.RandomAffine(degrees=0, translate=(0.1, 0.1), scale=(0.85, 1.15)),
    transforms.ToTensor(),
    transforms.Normalize(mean=[0.485, 0.456, 0.406],   # ImageNet stats
                         std=[0.229, 0.224, 0.225]),
])

val_transform = transforms.Compose([
    transforms.Resize((IMG_SIZE, IMG_SIZE)),
    transforms.ToTensor(),
    transforms.Normalize(mean=[0.485, 0.456, 0.406],
                         std=[0.229, 0.224, 0.225]),
])


# ── Dataset loader (handles gif by skipping) ──────────────────────────────────
class SafeImageFolder(datasets.ImageFolder):
    """ImageFolder that skips unreadable files (gif, corrupt, etc.)."""
    VALID_EXT = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}

    def __init__(self, root, transform=None):
        super().__init__(root, transform=transform,
                         is_valid_file=self._is_valid)

    @staticmethod
    def _is_valid(path: str) -> bool:
        return pathlib.Path(path).suffix.lower() in SafeImageFolder.VALID_EXT


# ── Build MobileNetV2 model ───────────────────────────────────────────────────
def build_model(freeze_backbone: bool = True) -> nn.Module:
    model = models.mobilenet_v2(weights=models.MobileNet_V2_Weights.IMAGENET1K_V1)

    # Replace classifier for binary output
    in_features = model.classifier[1].in_features
    model.classifier = nn.Sequential(
        nn.Dropout(p=0.3),
        nn.Linear(in_features, 128),
        nn.ReLU(),
        nn.Dropout(p=0.2),
        nn.Linear(128, 1),       # Single logit for binary cross-entropy
    )

    if freeze_backbone:
        for param in model.features.parameters():
            param.requires_grad = False

    return model.to(device)


def unfreeze_top_layers(model: nn.Module, n: int = 4):
    """Unfreeze the last n feature blocks for fine-tuning."""
    blocks = list(model.features.children())
    for block in blocks[-n:]:
        for param in block.parameters():
            param.requires_grad = True


# ── Train one epoch ───────────────────────────────────────────────────────────
def train_epoch(model, loader, criterion, optimizer):
    model.train()
    total_loss, correct, total = 0.0, 0, 0
    for imgs, labels in loader:
        imgs, labels = imgs.to(device), labels.float().unsqueeze(1).to(device)
        optimizer.zero_grad()
        logits = model(imgs)
        loss = criterion(logits, labels)
        loss.backward()
        optimizer.step()
        total_loss += loss.item() * imgs.size(0)
        preds = (torch.sigmoid(logits) > 0.5).float()
        correct += (preds == labels).sum().item()
        total += imgs.size(0)
    return total_loss / total, correct / total


# ── Validate one epoch ────────────────────────────────────────────────────────
def val_epoch(model, loader, criterion):
    model.eval()
    total_loss, correct, total = 0.0, 0, 0
    with torch.no_grad():
        for imgs, labels in loader:
            imgs, labels = imgs.to(device), labels.float().unsqueeze(1).to(device)
            logits = model(imgs)
            loss = criterion(logits, labels)
            total_loss += loss.item() * imgs.size(0)
            preds = (torch.sigmoid(logits) > 0.5).float()
            correct += (preds == labels).sum().item()
            total += imgs.size(0)
    return total_loss / total, correct / total


# ── Training loop with early stopping ────────────────────────────────────────
def train_loop(model, train_loader, val_loader, epochs, lr, phase_name, log_writer):
    criterion = nn.BCEWithLogitsLoss()
    optimizer = optim.Adam(filter(lambda p: p.requires_grad, model.parameters()), lr=lr)
    scheduler = ReduceLROnPlateau(optimizer, mode="min", factor=0.5, patience=4, min_lr=1e-8)

    best_val_acc = 0.0
    patience_counter = 0
    best_state = None

    for epoch in range(1, epochs + 1):
        tr_loss, tr_acc = train_epoch(model, train_loader, criterion, optimizer)
        vl_loss, vl_acc = val_epoch(model, val_loader, criterion)
        scheduler.step(vl_loss)

        cur_lr = optimizer.param_groups[0]["lr"]
        print(f"  [{phase_name}] Epoch {epoch:>2}/{epochs} | "
              f"train_loss={tr_loss:.4f}  train_acc={tr_acc*100:.1f}%  |  "
              f"val_loss={vl_loss:.4f}  val_acc={vl_acc*100:.1f}%  |  lr={cur_lr:.2e}")

        # CSV log
        log_writer.writerow({
            "phase": phase_name, "epoch": epoch,
            "train_loss": round(tr_loss, 5), "train_acc": round(tr_acc, 5),
            "val_loss": round(vl_loss, 5),   "val_acc": round(vl_acc, 5),
            "lr": cur_lr,
        })

        # Track best
        if vl_acc > best_val_acc:
            best_val_acc = vl_acc
            best_state = {k: v.clone() for k, v in model.state_dict().items()}
            patience_counter = 0
            torch.save(best_state, OUTPUT_DIR / f"best_{phase_name}.pth")
        else:
            patience_counter += 1
            if patience_counter >= PATIENCE:
                print(f"  Early stopping at epoch {epoch} (no improvement for {PATIENCE} epochs)")
                break

    # Restore best weights
    if best_state:
        model.load_state_dict(best_state)

    return best_val_acc


# ── Main ──────────────────────────────────────────────────────────────────────
def main():
    torch.manual_seed(SEED)

    print("\n" + "=" * 64)
    print("   PPE Safety Gear Classifier — PyTorch Training")
    print("=" * 64)
    print(f"\n  Python     : {sys.version.split()[0]}")
    print(f"  PyTorch    : {torch.__version__}")
    print(f"  Device     : {device}  {'(GPU ✓)' if device.type == 'cuda' else '(CPU — will be slower)'}")
    print(f"\n  Dataset    : {DATASET_DIR}")

    if not DATASET_DIR.exists():
        print(f"\n[ERROR] Dataset folder not found: {DATASET_DIR}")
        sys.exit(1)

    # ── 1. Load full dataset ─────────────────────────────────────────────
    print("\n[1/5] Loading dataset...")
    full_dataset = SafeImageFolder(str(DATASET_DIR), transform=train_transform)

    print(f"  Class mapping : {full_dataset.class_to_idx}")
    for cls, idx in full_dataset.class_to_idx.items():
        n = sum(1 for _, label in full_dataset.samples if label == idx)
        print(f"    [{idx}] {cls:<35} {n} images")

    total = len(full_dataset)
    val_size   = int(total * VAL_SPLIT)
    train_size = total - val_size
    print(f"\n  Total: {total}  →  Train: {train_size}  |  Val: {val_size}")

    train_subset, val_subset = random_split(
        full_dataset, [train_size, val_size],
        generator=torch.Generator().manual_seed(SEED)
    )

    # Apply val transform to validation subset
    class SubsetTransform(torch.utils.data.Dataset):
        def __init__(self, subset, transform):
            self.subset = subset
            self.transform = transform
        def __len__(self): return len(self.subset)
        def __getitem__(self, idx):
            img_path, label = self.subset.dataset.samples[self.subset.indices[idx]]
            img = Image.open(img_path).convert("RGB")
            return self.transform(img), label

    val_data   = SubsetTransform(val_subset, val_transform)
    train_data = SubsetTransform(train_subset, train_transform)

    train_loader = DataLoader(train_data, batch_size=BATCH_SIZE, shuffle=True,  num_workers=0, pin_memory=False)
    val_loader   = DataLoader(val_data,   batch_size=BATCH_SIZE, shuffle=False, num_workers=0, pin_memory=False)

    # ── 2. Build model ───────────────────────────────────────────────────
    print("\n[2/5] Building model (MobileNetV2 pretrained on ImageNet)...")
    model = build_model(freeze_backbone=True)
    trainable = sum(p.numel() for p in model.parameters() if p.requires_grad)
    total_params = sum(p.numel() for p in model.parameters())
    print(f"  Trainable params: {trainable:,} / {total_params:,}")

    # ── 3. Phase 1: Head only ────────────────────────────────────────────
    print(f"\n[3/5] Phase 1 — Training head only (backbone frozen, up to {EPOCHS_HEAD} epochs)...")
    log_path = OUTPUT_DIR / "training_log.csv"
    log_fields = ["phase", "epoch", "train_loss", "train_acc", "val_loss", "val_acc", "lr"]
    with open(log_path, "w", newline="") as f:
        log_writer = csv.DictWriter(f, fieldnames=log_fields)
        log_writer.writeheader()

        best_head = train_loop(model, train_loader, val_loader,
                               EPOCHS_HEAD, LR_HEAD, "head", log_writer)

        # ── 4. Phase 2: Fine-tune ────────────────────────────────────────
        print(f"\n[4/5] Phase 2 — Fine-tuning top layers (up to {EPOCHS_FINE} epochs, lr={LR_FINE})...")
        unfreeze_top_layers(model, n=4)
        trainable2 = sum(p.numel() for p in model.parameters() if p.requires_grad)
        print(f"  Trainable params now: {trainable2:,}")

        best_fine = train_loop(model, train_loader, val_loader,
                               EPOCHS_FINE, LR_FINE, "fine", log_writer)

    final_acc = max(best_head, best_fine)

    # ── 5. Save ──────────────────────────────────────────────────────────
    print(f"\n[5/5] Saving model (best val accuracy: {final_acc*100:.2f}%)...")

    # a) State dict (preferred — smaller, portable)
    pth_path = OUTPUT_DIR / "ppe_classifier.pth"
    torch.save(model.state_dict(), pth_path)
    print(f"  [saved] State dict   → {pth_path}")

    # b) Full model (architecture + weights)
    full_path = OUTPUT_DIR / "ppe_classifier_full.pt"
    torch.save(model, full_path)
    print(f"  [saved] Full model   → {full_path}")

    # c) ONNX export
    try:
        onnx_path = OUTPUT_DIR / "ppe_classifier.onnx"
        dummy = torch.randn(1, 3, IMG_SIZE, IMG_SIZE).to(device)
        model.eval()
        torch.onnx.export(
            model, dummy, str(onnx_path),
            input_names=["image"],
            output_names=["logit"],
            dynamic_axes={"image": {0: "batch"}, "logit": {0: "batch"}},
            opset_version=12,
        )
        print(f"  [saved] ONNX model   → {onnx_path}")
    except Exception as e:
        print(f"  [skip]  ONNX export  → {e}")

    # d) Metadata
    metadata = {
        "model": "MobileNetV2",
        "framework": f"PyTorch {torch.__version__}",
        "class_names": CLASS_NAMES,
        "class_indices": {name: i for i, name in enumerate(CLASS_NAMES)},
        "input_shape": [3, IMG_SIZE, IMG_SIZE],
        "normalize_mean": [0.485, 0.456, 0.406],
        "normalize_std":  [0.229, 0.224, 0.225],
        "best_val_accuracy": round(final_acc, 4),
        "trained_at": datetime.now().isoformat(),
        "inference": {
            "threshold": 0.5,
            "above": "Wearing Safety Gear (compliant)",
            "below": "Not Wearing Safety Gear (violation)",
            "note": "Apply sigmoid to raw logit before thresholding"
        },
    }
    meta_path = OUTPUT_DIR / "metadata.json"
    with open(meta_path, "w") as f:
        json.dump(metadata, f, indent=2)
    print(f"  [saved] Metadata     → {meta_path}")
    print(f"  [saved] Training log → {log_path}")

    print("\n" + "=" * 64)
    print(f"  Training complete!  Best val accuracy: {final_acc*100:.2f}%")
    print(f"  All outputs saved to: {OUTPUT_DIR}")
    print("=" * 64 + "\n")


if __name__ == "__main__":
    main()
