import React, { useRef, useState } from 'react';

interface TouchRotaryKnobProps {
  label: string;
  value: number;
  min?: number;
  max?: number;
  defaultValue?: number;
  unit?: string;
  accentColor?: string;
  size?: number;
  onChange: (nextValue: number) => void;
}

export const TouchRotaryKnob: React.FC<TouchRotaryKnobProps> = ({
  label,
  value,
  min = 0,
  max = 100,
  defaultValue = 50,
  unit = '',
  accentColor = '#F59E0B',
  size = 56,
  onChange,
}) => {
  const dragRef = useRef<{ startY: number; startVal: number } | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const clamped = Math.min(max, Math.max(min, value));
  const norm = (clamped - min) / Math.max(1, max - min);
  // Arc spans -135 deg to +135 deg (270 deg total)
  const angleDeg = -135 + norm * 270;
  const r = size * 0.38;
  const cx = size / 2;
  const cy = size / 2;
  const circumference = 2 * Math.PI * r;
  const arcLength = circumference * 0.75;
  const dashOffset = arcLength * (1 - norm);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { startY: e.clientY, startVal: clamped };
    setIsDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const dy = dragRef.current.startY - e.clientY;
    const range = max - min;
    const sensitivity = 135; // 135px vertical drag = full range
    const next = Math.round(
      Math.min(max, Math.max(min, dragRef.current.startVal + (dy / sensitivity) * range))
    );
    if (next !== clamped) {
      if (typeof navigator !== 'undefined' && 'vibrate' in navigator && Math.abs(next - clamped) >= 4) {
        navigator.vibrate(4);
      }
      onChange(next);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore release errors
      }
      dragRef.current = null;
      setIsDragging(false);
    }
  };

  const handleDoubleClick = () => {
    onChange(defaultValue);
  };

  return (
    <div className="flex flex-col items-center gap-1 select-none">
      <div
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={clamped}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={handleDoubleClick}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
            e.preventDefault();
            onChange(Math.min(max, clamped + 2));
          } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
            e.preventDefault();
            onChange(Math.max(min, clamped - 2));
          }
        }}
        className={`touch-none-control relative flex items-center justify-center rounded-full cursor-ns-resize focus-visible:outline-2 focus-visible:outline-amber-400 transition-transform ${
          isDragging ? 'scale-105' : ''
        }`}
        style={{ width: size, height: size }}
        title={`${label}: ${clamped}${unit} (Arrastra arriba/abajo · Doble toque para reiniciar)`}
      >
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
          {/* Track Arc */}
          <circle
            cx={cx}
            cy={cy}
            r={r}
            fill="#131722"
            stroke="#262F42"
            strokeWidth={4}
            strokeDasharray={`${arcLength} ${circumference}`}
            strokeLinecap="round"
            transform={`rotate(135 ${cx} ${cy})`}
          />
          {/* Value Arc */}
          <circle
            cx={cx}
            cy={cy}
            r={r}
            fill="transparent"
            stroke={accentColor}
            strokeWidth={4}
            strokeDasharray={`${arcLength} ${circumference}`}
            strokeDashoffset={dashOffset}
            strokeLinecap="round"
            transform={`rotate(135 ${cx} ${cy})`}
          />
          {/* Inner Cap & Indicator */}
          <circle cx={cx} cy={cy} r={r - 6} fill="#1B2232" stroke="#334155" strokeWidth={1} />
          <g transform={`rotate(${angleDeg} ${cx} ${cy})`}>
            <line
              x1={cx}
              y1={cy - 3}
              x2={cx}
              y2={cy - r + 7}
              stroke="#F8FAFC"
              strokeWidth={2.2}
              strokeLinecap="round"
            />
          </g>
        </svg>
      </div>
      <span className="text-[11px] font-medium text-slate-400 leading-none truncate max-w-[74px]">
        {label}
      </span>
      <span className="font-mono text-[11px] text-slate-200 leading-none">
        {clamped}
        {unit}
      </span>
    </div>
  );
};
