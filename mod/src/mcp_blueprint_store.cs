using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>在本机保存玩家明确导出的蓝图文件，不执行蓝图数据。</summary>
    internal sealed class BlueprintStore
    {
        /// <summary>时间戳文件名沿用编辑器当前格式。</summary>
        private const string FILE_STAMP_FORMAT = "yyyyMMdd-HHmmss-fff";
        /// <summary>通过反斜杠或冒号阻止文件名转成其他路径。</summary>
        private static readonly char[] PATH_SEPARATORS = { Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar, ':', '/', '\\' };
        /// <summary>仅接受本地蓝图库所在路径。</summary>
        private readonly string root;

        /// <summary>一份蓝图的摘要；无效文件保留在列表中供玩家识别。</summary>
        internal sealed class Entry
        {
            /// <summary>蓝图文件名，包含 .json。</summary>
            internal string FileName { get; set; }
            /// <summary>蓝图标题。</summary>
            internal string Title { get; set; }
            /// <summary>蓝图宽度。</summary>
            internal int Width { get; set; }
            /// <summary>蓝图高度。</summary>
            internal int Height { get; set; }
            /// <summary>建筑、物质和标记记录总数。</summary>
            internal int Count { get; set; }
            /// <summary>文件是否为可读取的蓝图格式。</summary>
            internal bool Valid { get; set; }
        }

        /// <summary>默认使用当前玩家的本地应用数据目录。</summary>
        internal BlueprintStore(string root = null)
        {
            this.root = Path.GetFullPath(root ?? Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Lila.OniMcp", "blueprints"));
        }

        /// <summary>保存有效快照并返回唯一的时间戳文件名。</summary>
        internal string Save(BlueprintSheet sheet)
        {
            if (sheet == null) throw new ArgumentNullException(nameof(sheet));
            string json = sheet.Serialize();
            BlueprintSheet.Parse(json, 0, 0);
            EnsureDirectory();
            string stamp = System.DateTime.Now.ToString(FILE_STAMP_FORMAT);
            for (int suffix = 0; ; suffix++)
            {
                string fileName = stamp + (suffix == 0 ? "" : "-" + suffix) + ".json";
                string path = Path.Combine(root, fileName);
                try
                {
                    using (var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                    using (var writer = new StreamWriter(stream, new UTF8Encoding(false))) writer.Write(json);
                    return fileName;
                }
                catch (IOException error)
                {
                    int win32Error = error.HResult & 0xffff;
                    if (!File.Exists(path) || (win32Error != 80 && win32Error != 183)) throw;
                }
            }
        }

        /// <summary>列出时间较新的文件，坏文件作为 Valid=false 的条目保留。</summary>
        internal List<Entry> List()
        {
            EnsureSafePath(root, true, allowMissing: true);
            if (!Directory.Exists(root)) return new List<Entry>();
            EnsureSafePath(root, true);
            var entries = new List<System.Tuple<System.DateTime, Entry>>();
            foreach (string path in Directory.GetFiles(root, "*.json", SearchOption.TopDirectoryOnly))
            {
                string fileName = Path.GetFileName(path);
                var entry = new Entry { FileName = fileName, Title = "", Valid = false };
                System.DateTime modified = System.DateTime.MinValue;
                try
                {
                    EnsureSafePath(path, false);
                    modified = File.GetLastWriteTimeUtc(path);
                    if (new FileInfo(path).Length > BlueprintSheet.MAX_TEXT * 4L) throw new ArgumentException("蓝图文件过大");
                    string json = File.ReadAllText(path, Encoding.UTF8);
                    JObject document;
                    using (var reader = new Newtonsoft.Json.JsonTextReader(new StringReader(json))
                    { DateParseHandling = Newtonsoft.Json.DateParseHandling.None, MaxDepth = 16 })
                    {
                        document = JObject.Load(reader);
                        if (reader.Read()) throw new ArgumentException("蓝图后有多余内容");
                    }
                    BlueprintSheet.Parse(json, 0, 0);
                    var size = (JArray)document["size"];
                    var items = (JArray)document["items"];
                    var markers = (JArray)document["markers"];
                    entry.Title = (string)document["notes"]["title"];
                    entry.Width = (int)size[0];
                    entry.Height = (int)size[1];
                    entry.Count = items.Count + markers.Count;
                    entry.Valid = true;
                }
                catch (Exception) { }
                entries.Add(System.Tuple.Create(modified, entry));
            }
            return entries.OrderByDescending(item => item.Item1).ThenByDescending(item => item.Item2.FileName, StringComparer.Ordinal)
                .Select(item => item.Item2).ToList();
        }

        /// <summary>读取文件并完成完整格式校验，返回不改写的 UTF-8 JSON 原文。</summary>
        internal string Load(string fileName)
        {
            string path = ResolveFile(fileName);
            EnsureSafePath(path, false);
            if (new FileInfo(path).Length > BlueprintSheet.MAX_TEXT * 4L) throw new ArgumentException("蓝图文件过大");
            string json = File.ReadAllText(path, Encoding.UTF8);
            BlueprintSheet.Parse(json, 0, 0);
            return json;
        }

        /// <summary>创建蓝图库，并拒绝根目录或其祖先经过重解析点。</summary>
        private void EnsureDirectory()
        {
            EnsureSafePath(root, true, allowMissing: true);
            Directory.CreateDirectory(root);
            EnsureSafePath(root, true);
        }

        /// <summary>解析仅含文件名的蓝图路径，阻止路径穿越和绝对路径。</summary>
        private string ResolveFile(string fileName)
        {
            if (string.IsNullOrWhiteSpace(fileName) || fileName.IndexOfAny(PATH_SEPARATORS) >= 0 ||
                !string.Equals(Path.GetFileName(fileName), fileName, StringComparison.Ordinal) ||
                !fileName.EndsWith(".json", StringComparison.OrdinalIgnoreCase) || fileName == ".json")
                throw new ArgumentException("无效的蓝图文件名", nameof(fileName));
            string path = Path.GetFullPath(Path.Combine(root, fileName));
            if (!string.Equals(Path.GetDirectoryName(path), root, StringComparison.OrdinalIgnoreCase))
                throw new ArgumentException("蓝图路径越界", nameof(fileName));
            return path;
        }

        /// <summary>拒绝文件或蓝图库路径中的符号链接、目录联接和其他重解析点。</summary>
        private static void EnsureSafePath(string path, bool directory, bool allowMissing = false)
        {
            string full = Path.GetFullPath(path);
            var info = directory ? (FileSystemInfo)new DirectoryInfo(full) : new FileInfo(full);
            if (!info.Exists && !allowMissing) throw new FileNotFoundException("蓝图文件不存在", full);
            if (info.Exists && (info.Attributes & FileAttributes.ReparsePoint) != 0)
                throw new IOException("蓝图库不允许符号链接或目录联接");
            string parent = Path.GetDirectoryName(full);
            while (!string.IsNullOrEmpty(parent) && !string.Equals(parent, full, StringComparison.OrdinalIgnoreCase))
            {
                var parentInfo = new DirectoryInfo(parent);
                if (parentInfo.Exists && (parentInfo.Attributes & FileAttributes.ReparsePoint) != 0)
                    throw new IOException("蓝图库路径不允许经过符号链接或目录联接");
                string next = Path.GetDirectoryName(parent);
                if (string.IsNullOrEmpty(next) || string.Equals(next, parent, StringComparison.OrdinalIgnoreCase)) break;
                full = parent;
                parent = next;
            }
        }
    }
}
