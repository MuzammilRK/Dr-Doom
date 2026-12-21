/// <reference types="vite/client" />

declare module "canvas-confetti" {
  interface Options {
    particleCount?: number;
    spread?: number;
    origin?: { x?: number; y?: number };
    colors?: string[];
    angle?: number;
    startVelocity?: number;
    gravity?: number;
    drift?: number;
    ticks?: number;
    scalar?: number;
    zIndex?: number;
    disableForReducedMotion?: boolean;
  }
  type Confetti = (options?: Options) => Promise<null> | null;
  const confetti: Confetti & {
    create: (canvas: HTMLCanvasElement, options?: { resize?: boolean }) => Confetti;
    reset: () => void;
  };
  export default confetti;
}
