# Focus Tracker

## Privacy-Preserving Enterprise Workstation Presence and Ergonomic Telemetry System

**Author:** Aditya Pawar  
**Course:** CSCI 49000-AIT — AI for Internet of Things  
**Institution:** Purdue University Indianapolis  
**Semester:** Fall 2026

## Overview

Focus Tracker is a privacy-preserving workstation monitoring
system that uses a laptop webcam and an embedded machine
learning model to classify observable workstation behavior
into three categories:

- Focused: User is present and oriented toward the workstation.
- Distracted: User is interacting with a mobile phone.
- Away: User is absent from the camera's field of view.

The application performs inference locally in the browser
using WebAssembly. Webcam frames are not transmitted to
a remote inference server or saved by the application.

The classifications represent observable behavior rather
than a direct measurement of cognitive attention.

## Features

- Real-time webcam acquisition
- Local WebAssembly machine learning inference
- Live classification confidence visualization
- Confidence filtering and prediction debouncing
- Workstation session tracking
- Focused, distracted, away, and uncertain duration statistics
- Automated distraction reminders
- Ergonomic break reminders
- Automatic session termination during prolonged absence
- Persistent local session history
- Real-time inference latency measurements

## Technology Stack

- Next.js 16.4.6
- React
- TypeScript
- Tailwind CSS
- Edge Impulse
- MobileNetV2
- WebAssembly
- Browser MediaDevices API
- HTML Canvas API
- Browser localStorage

## Installation

Clone the final project branch:

```bash
git clone -b final-project https://github.com/ASPawar10/focus-tracker.git
cd focus-tracker
```

Install dependencies:

```bash
npm ci
```

Start the development server:

```bash
npm run dev
```

Open http://localhost:3000 in a modern browser.

Grant webcam permission when prompted.

A compatible Node.js installation and a webcam are required.
Camera access requires localhost or a secure HTTPS context.

## Production Build

```bash
npm run build
npm start
```

The production build and TypeScript validation were
successfully completed during final project verification.

## System Architecture

```mermaid
flowchart TD
    A[Laptop Webcam] --> B[Browser MediaDevices API]
    B --> C[96 x 96 RGB Image Preprocessing]
    C --> D[Edge Impulse WebAssembly Runtime]
    D --> E[MobileNetV2 Classifier]
    E --> F[Raw Class Probabilities]
    F --> G[Confidence Filter and Debouncing]
    G --> H[Confirmed Workstation State]
    H --> I[Session Analytics]
    H --> J[Automated Action Policies]
    I --> K[Browser localStorage]
    I --> L[React Dashboard]
    J --> L
    F --> L
```

All image processing, inference, session tracking,
and decision-making occur locally in the browser.

## Model Configuration

| Parameter | Configuration |
|---|---|
| Architecture | MobileNetV2 |
| Width multiplier | 0.35 |
| Input resolution | 96 x 96 |
| Color format | RGB |
| Input features | 27,648 |
| Hidden layer | 16 neurons |
| Dropout | 0.1 |
| Training cycles | 20 |
| Learning rate | 0.0005 |
| Training platform | Edge Impulse |
| Evaluated model variants | Float32 and INT8 |
| Output classes | Away, Distracted, Focused |

## Dataset

A custom webcam dataset containing 152 labeled images
was collected for model development.

| Class | Images |
|---|---:|
| Away | 50 |
| Distracted | 52 |
| Focused | 50 |
| Total | 152 |

The original Edge Impulse dataset contained a training
pool of 124 images and a separate test partition of
28 images.

A subsequent evaluation used 25 labeled observations
extracted from two newly recorded browser sessions.
These recordings were not used for model training
or hyperparameter selection.

## Experimental Results

### Original Edge Impulse Test Set

| Model | Accuracy | Macro F1 |
|---|---:|---:|
| Always-Focused baseline | 28.57% | 0.1481 |
| Float32 model | 100.00% | 1.0000 |
| INT8 model | 100.00% | 1.0000 |

Test set size: 28 images.

### Independent Browser Evaluation

| Model | Accuracy | Macro F1 |
|---|---:|---:|
| Always-Focused baseline | 48.00% | 0.2162 |
| Deployed model | 88.00% | 0.8806 |

Test set size: 25 observations from two new sessions.

The deployed model improved classification accuracy
by 40 percentage points over the baseline.

### Per-Class Independent Results

| Class | Support | Precision | Recall | F1 |
|---|---:|---:|---:|---:|
| Away | 5 | 0.8333 | 1.0000 | 0.9091 |
| Distracted | 8 | 0.7778 | 0.8750 | 0.8235 |
| Focused | 12 | 1.0000 | 0.8333 | 0.9091 |
| Macro average | 25 | 0.8704 | 0.9028 | 0.8806 |

### Independent Confusion Matrix

Rows represent actual labels. Columns represent
predicted labels.

| Actual / Predicted | Away | Distracted | Focused |
|---|---:|---:|---:|
| Away | 5 | 0 | 0 |
| Distracted | 1 | 7 | 0 |
| Focused | 0 | 2 | 10 |

## Reproducing Evaluation Results

The evaluation directory contains:

- independent_evaluation.csv: Labeled observations,
  recording timestamps, session identifiers, raw
  predictions, and baseline predictions.
- evaluate.py: Metric calculation script.

Run:

```bash
python3 evaluation/evaluate.py
```

No external Python packages are required.

Expected results:

```text
Deployed model (n=25)
Accuracy: 88.00%
Macro precision: 0.8704
Macro recall: 0.9028
Macro F1: 0.8806

Always-Focused baseline (n=25)
Accuracy: 48.00%
Macro precision: 0.1600
Macro recall: 0.3333
Macro F1: 0.2162
```

This command reproduces metrics from the recorded
predictions. It does not rerun inference on the original
webcam recordings.

## Deployment Performance

| Metric | Result |
|---|---:|
| Representative mean classifier latency | 2.41 ms |
| Nominal sampling interval | 250 ms |
| Nominal sampling frequency | 4 Hz |
| Confidence threshold | 80% |
| Debounce requirement | 3 predictions |
| WASM binary size | 8,806,818 bytes |
| Estimated INT8 flash footprint | 532 KB |
| Estimated INT8 RAM footprint | 248.7 KB |

Classifier latency is measured using performance.now()
around the classifier execution call. It excludes webcam
acquisition, preprocessing, and interface rendering.

The WebAssembly binary includes runtime components and
should not be interpreted as the standalone neural
network size.

Resource estimates are supplied by Edge Impulse and
are distinct from direct measurements on the laptop.

## Automated Decision Policies

| Condition | Action |
|---|---|
| Distracted for 6 consecutive seconds | Display distraction reminder |
| Focused for 60 consecutive minutes | Recommend ergonomic break |
| Away for 15 consecutive minutes | Automatically end session |
| Low confidence or unstable prediction | Mark state as Uncertain |

The distraction reminder was tested through live use.
The longer-duration policies are implemented but were
not fully exercised during final verification.

## Privacy Design

- Inference runs locally in the browser.
- No raw webcam frames are persisted by the application.
- No microphone access is requested.
- Completed session statistics are stored using localStorage.
- Users can clear their stored session history.
- No external inference backend or telemetry database is required.

## Limitations

- The custom dataset is relatively small.
- Session independence of the original training and test
  partitions was not verified.
- Independent testing covers two new recording sessions,
  but observations within a session are temporally correlated.
- The model may confuse focused and distracted behavior.
- Lighting, posture, and camera angle can affect predictions.
- Browser timer throttling can interrupt continuous monitoring.
- The browser preprocessing differs from the shortest-axis
  resizing configured in Edge Impulse.
- The standalone neural network size and deployed runtime
  quantization variant were not independently verified.
- Observable workstation behavior is not equivalent to
  cognitive attention or employee productivity.

## Future Work

- Collect a larger, session-grouped, multi-user dataset.
- Improve robustness across lighting and camera conditions.
- Align browser preprocessing with training preprocessing.
- Investigate model and runtime footprint optimization.
- Evaluate confidence calibration and abstention behavior.
- Conduct longer-duration automated policy testing.

## Author

Aditya Pawar

Purdue University Indianapolis  
Computer Science  
Fall 2026