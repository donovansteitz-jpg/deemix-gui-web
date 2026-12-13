declare module 'butterchurn' {
  export interface ButterchurnVisualizer {
    connectAudio(node: AudioNode): void;
    loadPreset(preset: unknown, blendTime?: number): void;
    render(): void;
    setRendererSize(width: number, height: number): void;
  }

  export interface ButterchurnOptions {
    width?: number;
    height?: number;
    pixelRatio?: number;
    textureRatio?: number;
  }

  const butterchurn: {
    createVisualizer(
      context: AudioContext,
      canvas: HTMLCanvasElement,
      options?: ButterchurnOptions,
    ): ButterchurnVisualizer;
  };

  export default butterchurn;
}

declare module 'butterchurn-presets' {
  export interface ButterchurnPreset {
    baseVals?: { rating?: number; [key: string]: unknown };
    [key: string]: unknown;
  }

  const presets: {
    getPresets(): Record<string, ButterchurnPreset>;
  };

  export default presets;
}
