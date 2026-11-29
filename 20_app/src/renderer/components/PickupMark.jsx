import React from "react";

export default function PickupMark({ decorative = false }) {
  return <span
    className="pickup-mark"
    role={decorative ? undefined : "img"}
    aria-hidden={decorative || undefined}
    aria-label={decorative ? undefined : "ピックアップ済み"}
    title={decorative ? undefined : "ピックアップ済み"}
  />;
}
