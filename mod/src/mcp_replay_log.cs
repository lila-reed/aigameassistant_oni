using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading.Tasks;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using static Lila.OniMcp.McpInput;

namespace Lila.OniMcp
{
    /// <summary>有界复盘日志。只有主线程改索引。后台只写已封口的字节数组，不持有游戏对象。</summary>
    internal sealed class McpReplayLog
    {
        // 每条 JSON 后接时间、两个实体 ID、类型和长度，逆序跳过无关记录，无需反序列化整页。
        // 兼容早期页。长度高位标明有坐标和任务编号，查询稀疏目标时不解析其他行。
        private const int INDEXED = 0x8000, EXTRA = 3 * sizeof(int);
        private const int TRAILER = 8 + 4 + 4 + 1 + 2;
        internal const int PAGE = 128 * 1024, MAX_PAGES = 512, MAX_PENDING = 4, MAX_ROW = 2048;
        private const int MAX_SESSIONS = 4, MAX_DECODE = 160, MAX_READ = 3;
        private const int MISSING = int.MinValue;
        // 高五位是常见事件，低三位是分组。旧页的高位为零，仍按正文匹配。
        private const int GROUP_BITS = 3, GROUP_MASK = (1 << GROUP_BITS) - 1;
        private static readonly string[] Codes = { "", "settings", "record_start", "record_end", "chore_selected",
            "chore_started", "chore_ended", "work_started", "work_stopped", "work_completed", "device_state",
            "device_started", "device_stopped", "device_operational", "device_unavailable", "baseline", "changed" };
        private const double SEAL_SECONDS = 60;
        private static readonly string[] Groups = { "meta", "crew", "device", "cells", "pipes" };

        /// <summary>文件名只含本地产生的 GUID 和标量索引。写完释放数据，仅保留页目录。</summary>
        private sealed class Page
        {
            internal string save, session, file;
            internal int first, last, length, dropped;
            internal double start, end;
            internal byte[] bytes;
            internal Task writing;

            /// <summary>只恢复本版本生成的页，忽略不完整或格式异常的文件。</summary>
            internal static Page Load(FileInfo info)
            {
                var parts = info.Name.Split('.');
                var page = new Page { file = info.FullName };
                if (parts.Length != 8 || !Guid.TryParseExact(parts[0], "N", out _) || !Guid.TryParseExact(parts[1], "N", out _) ||
                    !int.TryParse(parts[2], out page.first) || !int.TryParse(parts[3], out page.last) ||
                    !long.TryParse(parts[4], out long start) || !long.TryParse(parts[5], out long end) ||
                    !int.TryParse(parts[6], out page.dropped) || page.first < 1 || page.last < page.first ||
                    page.last - page.first >= PAGE / TRAILER || start < 0 || end < start ||
                    info.Length > PAGE || info.Length < TRAILER * (page.last - page.first + 1)) return null;
                page.save = parts[0]; page.session = parts[1];
                page.start = start / 1000d; page.end = end / 1000d;
                page.length = (int)info.Length;
                return page;
            }
        }

        private readonly List<Page> pages = new List<Page>();
        private readonly byte[] buffer = new byte[PAGE], scratch = new byte[PAGE];
        private readonly BinaryWriter writer;
        private string directory, save, session;
        private double now, started, nextTrim, floor;
        private Page current;
        private int sequence, dropped, peakPending;
        private bool limited;
        internal string Warning { get; private set; }
        internal string Session => session;
        internal string Save => save;
        internal int Cycles { get; set; } = 2;
        private double Window => Cycles * 600d;
        internal double Now => now;

        internal McpReplayLog() { writer = new BinaryWriter(new MemoryStream(buffer)); }

        /// <summary>索引可从磁盘重建。切换存档时不会把另一存档的记录交给调用方。</summary>
        internal void Open(string folder, string saveId, string token, double time)
        {
            Close();
            directory = folder;
            save = saveId ?? token;
            session = token;
            started = now = floor = time;
            sequence = dropped = peakPending = 0;
            limited = false; Warning = null;
            NewPage();
            try
            {
                var root = Directory.CreateDirectory(directory);
                foreach (var info in root.EnumerateFiles("*.rpl").OrderBy(i => i.LastWriteTimeUtc))
                {
                    var p = Page.Load(info);
                    if (p != null) pages.Add(p);
                }
                Trim();
            }
            catch (Exception e) { Warn(e); }
        }

        /// <summary>无编号旧档第一次保存时，沿用同一条临时时间线。另存为新档时改由 Open 隔离。</summary>
        internal void Bind(string id)
        {
            if (save != session || id == null) return;
            Finish(true);
            foreach (var p in pages.Where(p => p.session == session && p.save == save))
            {
                try
                {
                    string path = Path.Combine(directory, id + Path.GetFileName(p.file).Substring(save.Length));
                    File.Move(p.file, path);
                    p.file = path; p.save = id;
                }
                catch (Exception error) { Warn(error); }
            }
            save = current.save = id;
        }

        private void Warn(Exception e) { Warning = "Replay IO: " + e.GetType().Name; }

        /// <summary>丢弃已写入的内存副本。I/O 失败留有计数，绝不无限重试或排队。</summary>
        private int Finish(bool wait)
        {
            int pending = 0;
            for (int i = pages.Count - 1; i >= 0; i--)
            {
                var p = pages[i];
                if (p.writing == null) continue;
                if (!wait && !p.writing.IsCompleted) { pending++; continue; }
                try { p.writing.GetAwaiter().GetResult(); }
                catch (Exception e)
                {
                    Warn(e);
                    dropped += p.last - p.first + 1;
                    pages.RemoveAt(i);
                }
                p.bytes = null; p.writing = null;
            }
            return pending;
        }

        private void NewPage()
        {
            writer.BaseStream.Position = 0;
            current = new Page { save = save, session = session, first = sequence + 1, last = sequence, bytes = buffer };
        }

        /// <summary>只在保存或退出时等待写盘，平时最多排队四页。临时文件完整写好再改名。</summary>
        internal bool Flush(bool wait)
        {
            if (session == null) return true;
            int pending = Finish(wait);
            if (current.length == 0) return true;
            if (pending >= MAX_PENDING) return false;
            var p = current;
            p.dropped = dropped;
            p.file = Path.Combine(directory, string.Join(".", save, session, p.first, p.last,
                (long)Math.Round(p.start * 1000), (long)Math.Round(p.end * 1000), dropped, "rpl"));
            p.bytes = new byte[p.length];
            Buffer.BlockCopy(buffer, 0, p.bytes, 0, p.length);
            pages.Add(p);
            p.writing = Task.Run(() =>
            {
                string temp = p.file + ".tmp";
                try { File.WriteAllBytes(temp, p.bytes); File.Move(temp, p.file); }
                finally { if (File.Exists(temp)) File.Delete(temp); }
            });
            peakPending = Math.Max(peakPending, pending + 1);
            NewPage();
            if (wait) Finish(true);
            if (pages.Count > MAX_PAGES) Trim();
            return true;
        }

        /// <summary>最旧时间下限单调递增。调大保留期不会重新显示已过期的半页。</summary>
        internal void Tick(double time)
        {
            now = Math.Max(now, time);
            floor = Math.Max(floor, now - Window);
            if (now < nextTrim) return;
            nextTrim = now + 5;
            if (current.length > 0 && now - current.start >= SEAL_SECONDS) Flush(false);
            Trim();
        }

        /// <summary>周期窗口、同档分支数和所有存档共用的磁盘上限。可见行另按精确时间过滤。</summary>
        internal void Trim()
        {
            Finish(false);
            floor = Math.Max(floor, now - Window);
            var ends = new Dictionary<string, double> { [session] = now };
            for (int i = pages.Count - 1; i >= 0; --i)
            {
                var p = pages[i];
                if (p.save != save) continue;
                if (!ends.ContainsKey(p.session) && ends.Count < MAX_SESSIONS) ends.Add(p.session, p.end);
                if (!ends.TryGetValue(p.session, out double end) || p.end < end - Window || p.session == session && p.end < floor)
                    Delete(i);
            }
            while (pages.Count > MAX_PAGES && pages[0].writing == null)
            {
                if (pages[0].session == session)
                {
                    limited = true;
                    floor = Math.Max(floor, pages[0].end);
                }
                Delete(0);
            }
        }

        private void Delete(int i)
        {
            var p = pages[i];
            if (p.writing != null) return;
            try { File.Delete(p.file); }
            catch (Exception e) { Warn(e); }
            pages.RemoveAt(i);
        }

        internal void Close()
        {
            Flush(true);
            pages.Clear();
            save = session = null;
            current = null;
            nextTrim = 0;
        }

        /// <summary>事件只持有序列化后的字节。过大的记录和磁盘拥堵都在查询中报告。</summary>
        internal void Append(double time, string group, JObject row)
        {
            if (session == null) return;
            now = Math.Max(now, time);
            string json = row.ToString(Formatting.None);
            int length = Encoding.UTF8.GetByteCount(json);
            if (length > MAX_ROW || current.length + length + TRAILER + EXTRA > PAGE && !Flush(false))
            { dropped++; return; }
            Encoding.UTF8.GetBytes(json, 0, json.Length, buffer, current.length);
            writer.BaseStream.Position += length;
            writer.Write((int?)row["x"] ?? MISSING);
            writer.Write((int?)row["y"] ?? MISSING);
            writer.Write((int?)row["choreId"] ?? MISSING);
            writer.Write(Math.Round(now, 3));
            writer.Write((int?)row["dupeId"] ?? MISSING);
            writer.Write((int?)row["deviceId"] ?? MISSING);
            int code = Math.Max(0, Array.IndexOf(Codes, (string)row["event"]));
            writer.Write((byte)((code << GROUP_BITS) | Array.IndexOf(Groups, group)));
            writer.Write((ushort)(length | INDEXED));
            if (current.length == 0) current.start = now;
            current.length += length + TRAILER + EXTRA;
            current.end = now;
            current.last = ++sequence;
        }


        /// <summary>当前分支与同档旧分支分开列出。容量只表示日志持有的字节数组，不含 Unity 堆。</summary>
        internal JObject Status()
        {
            int pending = Finish(false);
            var timelines = new JArray();
            var local = pages.Where(p => p.save == save).Concat(new[] { current }).ToArray();
            foreach (var line in local.Reverse().GroupBy(p => p.session))
            {
                bool active = line.Key == session;
                double end = active ? now : line.Max(p => p.end);
                double start = active ? Math.Max(floor, started) : Math.Max(end - Window, line.Min(p => p.start));
                timelines.Add(JObject.FromObject(new
                {
                    session = line.Key,
                    active,
                    from = start,
                    now = end,
                    first = line.Min(p => p.first),
                    last = line.Max(p => p.last),
                    dropped = active ? dropped : line.Max(p => p.dropped)
                }));
            }
            return JObject.FromObject(new
            {
                session,
                now,
                from = floor,
                dropped,
                limited,
                warning = Warning,
                timelines,
                storage = new
                {
                    retainedBufferBytes = 2 * PAGE + pages.Sum(p => p.bytes?.Length ?? 0),
                    maxBufferBytes = (2 + MAX_PENDING) * PAGE,
                    pending,
                    peakPending,
                    activeBytes = local.Where(p => p.session == session).Sum(p => p.length),
                    diskBytes = pages.Where(p => p.writing == null).Sum(p => p.length),
                    maxDiskBytes = PAGE * MAX_PAGES,
                    pages = pages.Count,
                    events = sequence
                }
            });
        }

        /// <summary>一次最多读三页并解析有限的候选行。即使 rows 为空也须依据 nextBefore 判断是否读完。</summary>
        internal JObject Query(JObject args)
        {
            Only(args, "session", "group", "since", "until", "lastSeconds", "before", "limit", "dupeId", "deviceId", "choreId", "chore",
                "event", "prefab", "subscription", "world", "x", "y");
            string id = args["session"] == null ? session : Text(args, "session");
            string group = Text(args, "group");
            int type = Array.IndexOf(Groups, group);
            int wanted = args["event"] == null ? 0 : Array.IndexOf(Codes, Text(args, "event"));
            if (type < 0 && group != "all") throw new ArgumentException("Unknown history group");
            int before = Int(args, "before", 1, int.MaxValue, int.MaxValue);
            int limit = Int(args, "limit", 1, 40, 12);
            int? dupe = args["dupeId"] == null ? (int?)null : Int(args, "dupeId", int.MinValue + 1, int.MaxValue);
            int? device = args["deviceId"] == null ? (int?)null : Int(args, "deviceId", int.MinValue + 1, int.MaxValue);
            int x = Int(args, "x", 0, int.MaxValue, MISSING), y = Int(args, "y", 0, int.MaxValue, MISSING);
            int choreId = Int(args, "choreId", int.MinValue + 1, int.MaxValue, MISSING);
            foreach (string k in new[] { "event", "prefab", "subscription", "chore" }) if (args[k] != null) Text(args, k);
            foreach (string k in new[] { "world" }) if (args[k] != null) Int(args, k, 0, int.MaxValue);
            var filters = new[] { "event", "prefab", "subscription", "x", "y", "world", "choreId", "chore" }.Where(k => args[k] != null).ToArray();
            Finish(false);
            bool active = id == session;
            var line = pages.Where(p => p.save == save && p.session == id).OrderByDescending(p => p.first).ToList();
            if (active) line.Insert(0, current);
            if (line.Count == 0) throw new ArgumentException("Unknown timeline for this colony");
            double end = active ? now : line[0].end;
            double from = active ? Math.Max(end - Window, floor) : Math.Max(end - Window, line.Last().start);
            int lost = active ? dropped : line.Max(p => p.dropped);
            double since = McpReplay.Number(args, "since", 0, double.MaxValue, 0);
            double until = McpReplay.Number(args, "until", 0, double.MaxValue, end);
            if (since > until && args["until"] != null) throw new ArgumentException("Invalid history range");
            if (args["lastSeconds"] != null) since = Math.Max(since, end - McpReplay.Number(args, "lastSeconds", 0, double.MaxValue, Window));
            var rows = new JArray();
            int decoded = 0, read = 0, unreadable = 0;
            int? next = null;
            foreach (var p in line)
            {
                if (p.first >= before || p.length == 0 || p.end + 0.001 < Math.Max(since, from) || p.start - 0.001 > until) continue;
                if (++read > MAX_READ) { next = Math.Min(before, p.last + 1); break; }
                try
                {
                    var bytes = p.bytes ?? scratch;
                    if (p.bytes == null)
                    {
                        using (var file = File.OpenRead(p.file))
                        {
                            int offset = 0;
                            while (offset < p.length)
                            {
                                int n = file.Read(scratch, offset, p.length - offset);
                                if (n <= 0) throw new EndOfStreamException();
                                offset += n;
                            }
                        }
                    }
                    using (var reader = new BinaryReader(new MemoryStream(bytes, 0, p.length, false)))
                    {
                        int pos = p.length;
                        for (int seq = p.last; seq >= p.first; seq--)
                        {
                            if (rows.Count >= limit || decoded >= MAX_DECODE) { next = seq + 1; break; }
                            reader.BaseStream.Position = pos - TRAILER;
                            double at = reader.ReadDouble();
                            int actor = reader.ReadInt32(), target = reader.ReadInt32(), key = reader.ReadByte();
                            int kind = key & GROUP_MASK, code = key >> GROUP_BITS;
                            int size = reader.ReadUInt16();
                            int length = size & ~INDEXED;
                            bool indexed = (size & INDEXED) != 0;
                            pos -= TRAILER + length + (indexed ? EXTRA : 0);
                            if (length > MAX_ROW || pos < 0 || kind >= Groups.Length || !IsFinite(at)) throw new InvalidDataException();
                            if (at + 0.0005 < Math.Max(from, since)) break;
                            if (seq >= before || at > until + 0.0005 || type >= 0 && kind != type ||
                                code != 0 && wanted != 0 && wanted != code ||
                                dupe.HasValue && dupe.Value != actor || device.HasValue && device.Value != target) continue;
                            if (indexed && (x != MISSING || y != MISSING || choreId != MISSING))
                            {
                                reader.BaseStream.Position = pos + length;
                                int rx = reader.ReadInt32(), ry = reader.ReadInt32(), job = reader.ReadInt32();
                                if (x != MISSING && x != rx || y != MISSING && y != ry || choreId != MISSING && choreId != job) continue;
                            }
                            decoded++;
                            var row = JObject.Parse(Encoding.UTF8.GetString(bytes, pos, length));
                            if (filters.Any(k => !JToken.DeepEquals(row[k], args[k]))) continue;
                            row["seq"] = seq; row["time"] = at; row["group"] = Groups[kind];
                            rows.Add(row);
                        }
                    }
                }
                catch (Exception e) { Warn(e); unreadable++; }
                if (next.HasValue) break;
            }
            return JObject.FromObject(new
            {
                session = id,
                active,
                now = end,
                from,
                rows,
                nextBefore = next,
                dropped = lost,
                limited = active ? limited : line.Last().first > 1,
                unreadable,
                warning = Warning
            });
        }

        private static bool IsFinite(double value) => !double.IsNaN(value) && !double.IsInfinity(value);
    }
}
