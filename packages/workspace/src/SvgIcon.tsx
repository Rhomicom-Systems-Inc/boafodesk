import { useEffect, useRef } from 'react';
import { createIcon, type IconName } from '@boafodesk/ui/icons';

/** Renders a decorative 16px vector stroke icon from `@boafodesk/ui/icons`. */
export function SvgIcon({
  name,
  size = 16,
  className,
}: {
  readonly name: IconName;
  readonly size?: number;
  readonly className?: string;
}) {
  const hostRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    host.replaceChildren(createIcon(name, { size }, host.ownerDocument));
  }, [name, size]);

  return (
    <span
      ref={hostRef}
      className={className ? `kd-svg-icon ${className}` : 'kd-svg-icon'}
      aria-hidden="true"
    />
  );
}
