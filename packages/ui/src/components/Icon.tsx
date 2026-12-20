'use client';

/** A Material Symbols glyph (self-hosted font from the material-symbols package). material3 skin only. */
export function Icon({ name, slot, className }: { name: string; slot?: string; className?: string }) {
  return (
    <span className={className ? `sym ${className}` : 'sym'} slot={slot} aria-hidden="true">
      {name}
    </span>
  );
}
