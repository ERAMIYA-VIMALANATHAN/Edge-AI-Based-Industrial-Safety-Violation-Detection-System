@echo off
title PPE Inference Server
cd /d "%~dp0"

echo.
echo  ================================================
echo   PPE Inference Server -- MobileNetV2 (CPU)
echo  ================================================
echo.

REM Use the project venv if available, else fall back to system Python
IF EXIST "venv_infer\Scripts\activate.bat" (
    echo  [INFO] Activating venv_infer...
    call venv_infer\Scripts\activate.bat
) ELSE (
    echo  [WARN] venv_infer not found -- using system Python
    echo  [HINT] Run setup first:
    echo         python -m venv venv_infer
    echo         venv_infer\Scripts\activate
    echo         pip install flask flask-cors torch torchvision pillow --index-url https://download.pytorch.org/whl/cpu
    pause
    exit /b 1
)

REM Check model file exists
IF NOT EXIST "model_output\ppe_classifier_full.pt" (
    echo.
    echo  [ERROR] Model not found: model_output\ppe_classifier_full.pt
    echo  [HINT]  Train first: python train_model.py
    pause
    exit /b 1
)

echo  [INFO] Starting inference server on http://localhost:5001
echo  [INFO] Press Ctrl+C to stop
echo.
python inference_server.py

pause
