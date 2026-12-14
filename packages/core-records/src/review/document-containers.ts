// SPDX-License-Identifier: AGPL-3.0-only
type Read = (from: number, length: number) => Promise<Uint8Array>;
const view = (bytes: Uint8Array): DataView =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const u16 = (bytes: Uint8Array, at: number): number => view(bytes).getUint16(at, true);
const u32 = (bytes: Uint8Array, at: number): number => view(bytes).getUint32(at, true);
const text = (bytes: Uint8Array): string => new TextDecoder('utf-8', { fatal: true }).decode(bytes);

async function matchingLocalHeader(
  read: Read,
  entry: Uint8Array,
  name: string,
  directoryAt: number,
): Promise<boolean> {
  const flags = u16(entry, 8);
  const method = u16(entry, 10);
  const nameLength = u16(entry, 28);
  const localAt = u32(entry, 42);
  if (localAt + 30 > directoryAt) return false;
  const local = await read(localAt, 30);
  if (
    u32(local, 0) !== 0x04034b50 ||
    u16(local, 6) !== flags ||
    u16(local, 8) !== method ||
    u16(local, 26) !== nameLength
  )
    return false;
  const dataAt = localAt + 30 + nameLength + u16(local, 28);
  if (dataAt + u32(entry, 20) > directoryAt) return false;
  if (text(await read(localAt + 30, nameLength)) !== name) return false;
  return true;
}

/** Read the ZIP directory and matching local headers, without inflating untrusted content. */
export async function officeZip(read: Read, size: number, wanted: string): Promise<boolean> {
  if (size < 22) return false;
  const tailAt = Math.max(0, size - 65_557);
  const tail = await read(tailAt, size - tailAt);
  let end = tail.length - 22;
  while (
    end >= 0 &&
    (u32(tail, end) !== 0x06054b50 || end + 22 + u16(tail, end + 20) !== tail.length)
  )
    end -= 1;
  if (end < 0 || u16(tail, end + 4) !== 0 || u16(tail, end + 6) !== 0) return false;
  const count = u16(tail, end + 10);
  const directorySize = u32(tail, end + 12);
  const directoryAt = u32(tail, end + 16);
  if (
    count === 0 ||
    count === 0xffff ||
    count !== u16(tail, end + 8) ||
    directorySize > 1024 * 1024 ||
    directoryAt + directorySize !== tailAt + end
  )
    return false;
  const directory = await read(directoryAt, directorySize);
  let offset = 0;
  const names = new Set<string>();
  for (let i = 0; i < count; i += 1) {
    if (offset + 46 > directory.length || u32(directory, offset) !== 0x02014b50) return false;
    const flags = u16(directory, offset + 8);
    const method = u16(directory, offset + 10);
    const nameLength = u16(directory, offset + 28);
    const next =
      offset + 46 + nameLength + u16(directory, offset + 30) + u16(directory, offset + 32);
    if (
      next > directory.length ||
      nameLength === 0 ||
      nameLength > 1024 ||
      (flags & 0x41) !== 0 ||
      ![0, 8].includes(method)
    )
      return false;
    const name = text(directory.subarray(offset + 46, offset + 46 + nameLength));
    if (names.has(name) || name.includes('\0')) return false;
    names.add(name);
    // oxlint-disable-next-line no-await-in-loop -- validate each directory entry against its local header
    if (!(await matchingLocalHeader(read, directory.subarray(offset, next), name, directoryAt)))
      return false;
    offset = next;
  }
  return offset === directory.length && names.has('[Content_Types].xml') && names.has(wanted);
}

const END = 0xfffffffe;
const FREE = 0xffffffff;

async function compoundFatIds(
  header: Uint8Array,
  sectorBytes: number,
  sectors: number,
  sector: (id: number) => Promise<Uint8Array>,
): Promise<readonly number[] | undefined> {
  const fatIds: number[] = [];
  for (let at = 76; at < 512; at += 4) if (u32(header, at) !== FREE) fatIds.push(u32(header, at));
  let next = u32(header, 68);
  const difatCount = u32(header, 72);
  const seen = new Set<number>();
  if (difatCount > sectors) return undefined;
  for (let i = 0; i < difatCount; i += 1) {
    if (seen.has(next)) return undefined;
    seen.add(next);
    // oxlint-disable-next-line no-await-in-loop -- sector links determine the next read
    const bytes = await sector(next);
    for (let at = 0; at < sectorBytes - 4; at += 4)
      if (u32(bytes, at) !== FREE) fatIds.push(u32(bytes, at));
    next = u32(bytes, sectorBytes - 4);
  }
  if (
    fatIds.length !== u32(header, 44) ||
    new Set(fatIds).size !== fatIds.length ||
    fatIds.length > Math.ceil(sectors / (sectorBytes / 4))
  )
    return undefined;
  return fatIds;
}

/** Compound-file directory entries distinguish legacy Word and PowerPoint containers. */
export async function officeCompound(read: Read, size: number, wanted: string): Promise<boolean> {
  if (size < 512) return false;
  const header = await read(0, 512);
  if (
    ![0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((b, i) => header[i] === b) ||
    u16(header, 28) !== 0xfffe
  )
    return false;
  const version = u16(header, 26);
  const shift = u16(header, 30);
  if (!((version === 3 && shift === 9) || (version === 4 && shift === 12))) return false;
  const sectorBytes = 2 ** shift;
  if (size % sectorBytes !== 0) return false;
  const sectors = size / sectorBytes - 1;
  const sector = async (id: number): Promise<Uint8Array> => {
    if (id >= sectors) throw new RangeError('Invalid document sector');
    return await read((id + 1) * sectorBytes, sectorBytes);
  };
  const fatIds = await compoundFatIds(header, sectorBytes, sectors, sector);
  if (fatIds === undefined) return false;
  const fat = new Map<number, Uint8Array>();
  let next = u32(header, 48);
  const seen = new Set<number>();
  let found = false;
  while (next !== END) {
    if (seen.has(next) || seen.size * sectorBytes >= 1024 * 1024) return false;
    seen.add(next);
    // oxlint-disable-next-line no-await-in-loop -- directory chain read in order
    const bytes = await sector(next);
    for (let at = 0; at < bytes.length; at += 128) {
      const length = u16(bytes, at + 64);
      if (bytes[at + 66] !== 2) continue;
      if (length < 2 || length > 64 || length % 2 !== 0 || u16(bytes, at + length - 2) !== 0)
        return false;
      const name = new TextDecoder('utf-16le', { fatal: true }).decode(
        bytes.subarray(at, at + length - 2),
      );
      if (name === wanted) found = true;
    }
    const fatIndex = Math.floor(next / (sectorBytes / 4));
    const fatId = fatIds[fatIndex];
    if (fatId === undefined) return false;
    if (!fat.has(fatId)) {
      // oxlint-disable-next-line no-await-in-loop -- cache only the FAT sectors this chain uses
      fat.set(fatId, await sector(fatId));
    }
    next = u32(fat.get(fatId)!, (next % (sectorBytes / 4)) * 4);
  }
  return found;
}
