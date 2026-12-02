"""Reproduce classification metrics from the saved independent evaluation CSV."""
import csv
from collections import Counter
from pathlib import Path

LABELS = ("Away", "Distracted", "Focused")
with Path(__file__).with_name("independent_evaluation.csv").open(newline="") as file:
    rows = list(csv.DictReader(file))

for title, column in (("Deployed model", "raw_prediction"), ("Always-Focused baseline", "always_focused_baseline")):
    counts = Counter((r["visual_ground_truth"], r[column]) for r in rows)
    accuracy = sum(counts[c, c] for c in LABELS) / len(rows)
    metrics = []
    print(f"\n{title} (n={len(rows)})")
    print("Confusion matrix (rows=actual, columns=predicted):", LABELS)
    for c in LABELS:
        print(c, [counts[c, p] for p in LABELS])
        tp = counts[c, c]
        predicted = sum(counts[a, c] for a in LABELS)
        actual = sum(counts[c, p] for p in LABELS)
        precision = tp / predicted if predicted else 0
        recall = tp / actual if actual else 0
        f1 = 2 * tp / (predicted + actual) if predicted + actual else 0
        metrics.append((precision, recall, f1))
    print(f"Accuracy: {accuracy:.2%}")
    for name, values in zip(("Macro precision", "Macro recall", "Macro F1"), zip(*metrics)):
        print(f"{name}: {sum(values) / len(LABELS):.4f}")
