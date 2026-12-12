declare module '@novnc/novnc' {
  export default class RFB extends EventTarget {
    constructor(target: HTMLElement, urlOrChannel: string | object, options?: object);
    viewOnly: boolean;
    scaleViewport: boolean;
    disconnect(): void;
  }
}
