/** The parts of the QZ Tray client (qz-tray 2.x) the POS uses for raw ESC/POS printing. */
declare module 'qz-tray' {
  interface QzConfig {
    readonly __brand: 'QzConfig';
  }
  const qz: {
    websocket: {
      isActive(): boolean;
      connect(options?: { retries?: number; delay?: number }): Promise<void>;
    };
    printers: { find(query?: string): Promise<string | string[]>; getDefault(): Promise<string> };
    configs: { create(printer: string, options?: Record<string, unknown>): QzConfig };
    print(config: QzConfig, data: unknown[]): Promise<void>;
  };
  export default qz;
}
