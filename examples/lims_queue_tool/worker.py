"""Example LIMS consumer and offline sample runner for the manifest check."""

import argparse
import base64
import csv
import io
import json
import os
import sys
from contextlib import suppress
from pathlib import Path

QUEUE = "lims.sample-manifest-check"
RESULT_QUEUE = f"{QUEUE}.results"
REPORT_NAME = "manifest-check.csv"


def check_manifest(body: bytes) -> dict:
    message = json.loads(body)
    if not isinstance(message, dict):
        raise ValueError("Expected a JSON object")
    request_id = message.get("request_id")
    samples = message.get("samples")
    if not isinstance(request_id, str) or not request_id.strip() or len(request_id.encode()) > 255:
        raise ValueError("request_id must be a non-empty string of up to 255 bytes")
    if (
        not isinstance(samples, list)
        or not samples
        or not all(isinstance(sample, dict) for sample in samples)
    ):
        raise ValueError("samples must be a non-empty array of objects")

    issues = []
    seen = set()
    for row, sample in enumerate(samples, start=1):
        sample_id = sample.get("sample_id")
        location = sample.get("location")
        if not isinstance(sample_id, str) or not sample_id.strip():
            issues.append((row, "sample_id", "required"))
        elif sample_id.strip() in seen:
            issues.append((row, "sample_id", "duplicate"))
        else:
            seen.add(sample_id.strip())
        if not isinstance(location, str) or not location.strip():
            issues.append((row, "location", "required"))

    report = io.StringIO(newline="")
    writer = csv.writer(report)
    writer.writerow(("row", "field", "issue"))
    writer.writerows(issues)
    return {
        "request_id": request_id,
        "queue": QUEUE,
        "status": "completed",
        "summary": f"已核对 {len(samples)} 条样本登记，发现 {len(issues)} 项问题。",
        "files": [
            {
                "name": REPORT_NAME,
                "content_base64": base64.b64encode(report.getvalue().encode()).decode(),
            }
        ],
    }


def consume(amqp_url: str) -> None:
    import pika

    def on_message(channel, delivery, _properties, body):
        try:
            result = check_manifest(body)
        except ValueError as error:
            print(f"Invalid LIMS message: {error}", file=sys.stderr, flush=True)
            channel.basic_reject(delivery_tag=delivery.delivery_tag, requeue=False)
            return
        channel.basic_publish(
            exchange="",
            routing_key=RESULT_QUEUE,
            body=json.dumps(result, ensure_ascii=False).encode(),
            properties=pika.BasicProperties(
                content_type="application/json",
                delivery_mode=2,
                correlation_id=result["request_id"],
            ),
            mandatory=True,
        )
        channel.basic_ack(delivery_tag=delivery.delivery_tag)

    with pika.BlockingConnection(pika.URLParameters(amqp_url)) as connection:
        channel = connection.channel()
        channel.queue_declare(queue=QUEUE, passive=True)
        channel.queue_declare(queue=RESULT_QUEUE, passive=True)
        channel.confirm_delivery()
        channel.basic_qos(prefetch_count=1)
        channel.basic_consume(queue=QUEUE, on_message_callback=on_message)
        print(f"Subscribed to {QUEUE}", flush=True)
        channel.start_consuming()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sample", type=Path, help="Check one JSON message locally")
    parser.add_argument("--output-dir", type=Path, help="Save the sample result and CSV")
    args = parser.parse_args()
    if args.sample:
        result = check_manifest(args.sample.read_bytes())
        output = json.dumps(result, ensure_ascii=False, indent=2) + "\n"
        if args.output_dir:
            args.output_dir.mkdir(parents=True, exist_ok=True)
            (args.output_dir / "result.json").write_text(output, encoding="utf-8")
            (args.output_dir / REPORT_NAME).write_bytes(
                base64.b64decode(result["files"][0]["content_base64"])
            )
        else:
            sys.stdout.buffer.write(output.encode())
        return
    if args.output_dir:
        parser.error("--output-dir requires --sample")
    amqp_url = os.environ.get("LIMS_AMQP_URL")
    if not amqp_url:
        parser.error("Set LIMS_AMQP_URL or provide --sample")
    with suppress(KeyboardInterrupt):
        consume(amqp_url)


if __name__ == "__main__":
    main()
