// Folder listings kept between scans, so a scan rereads only the folders that changed.
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { deserialize, serialize } from "node:v8";

/** Raise this when the stored format changes. */
const VERSION = 1;
/**
 * A folder that changed this recently, in milliseconds, is read again next time. A second change could still get
 * the same timestamp, and the listing would miss it.
 */
const SETTLED = 3000;

/** One number per folder: an array while scanning, and a typed array once loaded. */
type Column = { [index: number]: number; readonly length: number };

/**
 * What a scan needs to know about each folder: its subfolders, its links, and whether it is a skill. Folders are
 * numbered in the order they were found, which puts the subfolders of a folder next to each other.
 *
 * Checking a folder's change time is about ten times faster than reading the folder. The change time (ctime) moves
 * when an entry is added, removed, renamed, or replaced, and programs can't set it back as they can mtime.
 */
export class Listings {
  names: string[] = [];
  /** Change times. Zero marks a folder that must be read again. */
  times: Column = [];
  /** 1 for a folder with a SKILL.md, whose subfolders aren't scanned. */
  skills: Column = [];
  /** Where the subfolders and links of each folder start, and how many there are. */
  firstFolder: Column = [];
  folderCount: Column = [];
  firstLink: Column = [];
  linkCount: Column = [];
  linkNames: string[] = [];
  /** Where each link points, as written in the link. Empty if it isn't known. */
  linkTargets: string[] = [];
  /** 1 for a link to a folder that the scan reached without the link. Following it again would find nothing new. */
  linkSeen: Column = [];
  /** Every folder with a SKILL.md, so the next scan can show these skills before it checks the rest. */
  skillFolders: string[] = [];
  /** Folders where a walk starts: scan roots and followed links. */
  starts = new Map<string, { real: string; folder: number }>();

  add(name: string): number {
    const folder = this.names.length;
    this.names.push(name);
    this.times[folder] = this.skills[folder] = 0;
    this.firstFolder[folder] = this.folderCount[folder] = this.firstLink[folder] = this.linkCount[folder] = 0;
    return folder;
  }

  addLink(name: string, target: string, seen: number): number {
    const link = this.linkNames.length;
    this.linkNames.push(name);
    this.linkTargets.push(target);
    this.linkSeen[link] = seen;
    return link;
  }

  /** The number of the walk that starts at `directory`, or -1. Its folders' real paths depend on `real`. */
  start(directory: string, real: string): number {
    const start = this.starts.get(directory);
    return start?.real === real ? start.folder : -1;
  }

  /** The subfolders of a folder by name, to find what is known about each one after the folder itself changed. */
  subfolders(folder: number): Map<string, number> {
    const found = new Map<string, number>();
    if (folder < 0) return found;
    const first = this.firstFolder[folder];
    for (let i = first; i < first + this.folderCount[folder]; i++) found.set(this.names[i], i);
    return found;
  }

  /** Keep a listing read at `readAt` for the next scan, if the folder had settled by then. */
  settle(folder: number, directory: string, device: number, readAt: number): void {
    const stat = fs.statSync(directory, { throwIfNoEntry: false });
    if (stat && stat.dev === device && stat.ctimeMs < readAt - SETTLED) this.times[folder] = stat.ctimeMs;
  }

  /** Whether a folder is unchanged since its listing was read. */
  current(folder: number, directory: string, device: number): boolean {
    if (folder < 0 || !this.times[folder]) return false;
    try {
      const stat = fs.statSync(directory);
      return stat.ctimeMs === this.times[folder] && stat.dev === device;
    } catch {
      return false; // Reading the folder reports the error.
    }
  }

  /**
   * Load the listings saved under the same exclusions, which shape every listing. Without a usable file, the result
   * is empty and the scan reads every folder.
   */
  static load(file: string, excludes: string[], roots: string[]): Listings {
    const listings = new Listings();
    try {
      const data = deserialize(fs.readFileSync(file));
      if (data.version !== VERSION || data.excludes !== excludes.join("\0")) return listings;
      const { names, linkNames, linkTargets, ...rest } = data.listings;
      Object.assign(listings, rest, { names: split(names), linkNames: split(linkNames), linkTargets: split(linkTargets) });
      // Other roots may not reach the same skills, or a link's folder without the link.
      if (data.roots !== roots.join("\0")) {
        listings.skillFolders = [];
        listings.linkSeen = new Uint8Array(listings.linkNames.length);
      }
      return listings;
    } catch {
      return listings; // Missing or damaged. Nothing was assigned yet.
    }
  }

  /** Save for later scans. The scan's results don't depend on it, so a failure is ignored. */
  async save(file: string, excludes: string[], roots: string[]): Promise<void> {
    const temp = path.join(path.dirname(file), `.tui-skills-${randomBytes(6).toString("hex")}`);
    const { names, linkNames, linkTargets, starts, skillFolders } = this;
    const integers = (values: Column) => Uint32Array.from(values);
    const data = serialize({ version: VERSION, excludes: excludes.join("\0"), roots: roots.join("\0"), listings: {
      names: join(names), linkNames: join(linkNames), linkTargets: join(linkTargets), starts, skillFolders,
      times: Float64Array.from(this.times), skills: Uint8Array.from(this.skills), linkSeen: Uint8Array.from(this.linkSeen),
      firstFolder: integers(this.firstFolder), folderCount: integers(this.folderCount),
      firstLink: integers(this.firstLink), linkCount: integers(this.linkCount),
    } });
    try {
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await fsp.writeFile(temp, data, { mode: 0o600, flag: "wx" });
      await fsp.rename(temp, file);
    } catch {
      await fsp.rm(temp, { force: true }).catch(() => {});
    }
  }
}

// A file name can't hold a NUL character. One string loads much faster than an array of short ones.
const join = (values: string[]) => ({ count: values.length, text: values.join("\0") });
const split = ({ count, text }: ReturnType<typeof join>) => (count ? text.split("\0") : []);
