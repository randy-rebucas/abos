/**
 * A receipt printer on WebUSB (Chrome and Edge on desktop and Android). The browser remembers a
 * printer once it is paired, so later visits find it with getDevices() without asking again.
 * Only the parts of WebUSB used here are declared; the DOM library does not include them.
 */

interface USBEndpoint {
  endpointNumber: number;
  direction: 'in' | 'out';
  type: 'bulk' | 'interrupt' | 'isochronous';
}
interface USBAlternateInterface {
  alternateSetting: number;
  interfaceClass: number;
  endpoints: USBEndpoint[];
}
interface USBInterface {
  interfaceNumber: number;
  alternate: USBAlternateInterface;
  alternates: USBAlternateInterface[];
  claimed: boolean;
}
interface USBConfiguration {
  configurationValue: number;
  interfaces: USBInterface[];
}
interface USBDevice {
  vendorId: number;
  productId: number;
  productName?: string;
  manufacturerName?: string;
  serialNumber?: string;
  opened: boolean;
  configuration: USBConfiguration | null;
  configurations: USBConfiguration[];
  open(): Promise<void>;
  close(): Promise<void>;
  forget?(): Promise<void>;
  selectConfiguration(value: number): Promise<void>;
  claimInterface(interfaceNumber: number): Promise<void>;
  selectAlternateInterface(interfaceNumber: number, alternateSetting: number): Promise<void>;
  transferOut(endpointNumber: number, data: BufferSource): Promise<{ status: 'ok' | 'stall' | 'babble' }>;
}
interface USB {
  getDevices(): Promise<USBDevice[]>;
  requestDevice(options: { filters: { vendorId?: number; classCode?: number }[] }): Promise<USBDevice>;
}

function usb(): USB | null {
  if (typeof navigator === 'undefined') return null;
  return (navigator as Navigator & { usb?: USB }).usb ?? null;
}

export function usbSupported(): boolean {
  return usb() !== null;
}

export interface PrinterInfo {
  name: string;
}

function describe(d: USBDevice): PrinterInfo {
  const name = [d.manufacturerName, d.productName].filter(Boolean).join(' ').trim();
  return {
    name:
      name ||
      `USB device ${d.vendorId.toString(16).padStart(4, '0')}:${d.productId.toString(16).padStart(4, '0')}`,
  };
}

const KEY = 'abos.usbPrinter';

/** Which of the browser's permitted devices is the printer (it may know more than one). */
function remember(d: USBDevice) {
  localStorage.setItem(
    KEY,
    JSON.stringify({ vendorId: d.vendorId, productId: d.productId, serialNumber: d.serialNumber ?? null }),
  );
}

async function findDevice(): Promise<USBDevice | null> {
  const api = usb();
  if (!api) return null;
  const raw = localStorage.getItem(KEY);
  if (!raw) return null;
  const want = JSON.parse(raw) as { vendorId: number; productId: number; serialNumber: string | null };
  const devices = await api.getDevices();
  return (
    devices.find(
      (d) =>
        d.vendorId === want.vendorId &&
        d.productId === want.productId &&
        (want.serialNumber === null || d.serialNumber === want.serialNumber),
    ) ?? null
  );
}

/** Asks the user to choose the printer (must be called from a click). */
export async function pairPrinter(): Promise<PrinterInfo> {
  const api = usb();
  if (!api)
    throw new Error('This browser cannot use USB printers. Use Chrome or Edge, or print from the browser.');
  const device = await api.requestDevice({ filters: [] });
  remember(device);
  return describe(device);
}

/** The paired printer, if the browser still has permission for it. */
export async function pairedPrinter(): Promise<PrinterInfo | null> {
  const d = await findDevice().catch(() => null);
  return d ? describe(d) : null;
}

export async function forgetPrinter(): Promise<void> {
  const d = await findDevice().catch(() => null);
  localStorage.removeItem(KEY);
  if (d?.forget) await d.forget().catch(() => undefined);
}

/** The interface with a bulk OUT endpoint (printer class 7 preferred). */
function outEndpoint(
  d: USBDevice,
): { iface: USBInterface; alt: USBAlternateInterface; endpoint: number } | null {
  const ifaces = d.configuration?.interfaces ?? [];
  const candidates: { iface: USBInterface; alt: USBAlternateInterface; endpoint: number }[] = [];
  for (const iface of ifaces) {
    for (const alt of iface.alternates) {
      const ep = alt.endpoints.find((e) => e.direction === 'out' && e.type === 'bulk');
      if (ep) candidates.push({ iface, alt, endpoint: ep.endpointNumber });
    }
  }
  return candidates.find((c) => c.alt.interfaceClass === 7) ?? candidates[0] ?? null;
}

/** Sends raw ESC/POS bytes to the paired printer. */
export async function writeToPrinter(data: Uint8Array): Promise<void> {
  const d = await findDevice();
  if (!d) throw new Error('No USB printer is paired on this device. Pair one in Settings → POS.');
  if (!d.opened) await d.open();
  if (!d.configuration) await d.selectConfiguration(d.configurations[0]?.configurationValue ?? 1);
  const target = outEndpoint(d);
  if (!target) throw new Error('This USB device has no printer output. Is it the receipt printer?');
  if (!target.iface.claimed) await d.claimInterface(target.iface.interfaceNumber);
  if (target.iface.alternate.alternateSetting !== target.alt.alternateSetting) {
    await d.selectAlternateInterface(target.iface.interfaceNumber, target.alt.alternateSetting);
  }
  // Some printers have small buffers; send in chunks.
  const CHUNK = 4096;
  for (let i = 0; i < data.length; i += CHUNK) {
    const res = await d.transferOut(target.endpoint, data.slice(i, i + CHUNK));
    if (res.status !== 'ok') throw new Error(`The printer did not accept the data (${res.status}).`);
  }
}
