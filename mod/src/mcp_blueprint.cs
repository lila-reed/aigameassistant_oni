using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>只保存数据快照。编辑用全局格，交换文本以占地和标记共同的左下角为原点。</summary>
    internal sealed class BlueprintSheet
    {
        /// <summary>交换格式与上限，同步 server 的 blueprint.ts。</summary>
        internal const string FORMAT = "oni.blueprint.v1";
        internal const int MAX_TEXT = 1048576, MAX_ITEMS = 4096, MAX_MARKS = 99, MAX_SIDE = 512;
        internal static readonly string[] Kinds = { "building", "wall", "pipe", "wire", "matter" };
        internal static readonly string[] Fields = { "title", "function", "construction", "startup", "remarks" };
        /// <summary>同层同锚点的重复框选覆盖旧快照。格内物质使用独立键。</summary>
        internal readonly Dictionary<string, JObject> Items = new Dictionary<string, JObject>();
        /// <summary>编号独立于位置，删除其他标记不会改变正文中引用的编号。</summary>
        internal readonly SortedDictionary<int, JObject> Marks = new SortedDictionary<int, JObject>();
        /// <summary>模块说明，从不解析为命令。</summary>
        internal JObject Notes = new JObject(Fields.Select(field => new JProperty(field, "")));
        /// <summary>编辑副本，记录只在需要改变时替换。</summary>
        internal BlueprintSheet Copy()
        {
            var sheet = new BlueprintSheet { Notes = (JObject)Notes.DeepClone() };
            foreach (var p in Items) sheet.Items.Add(p.Key, p.Value);
            foreach (var p in Marks) sheet.Marks.Add(p.Key, (JObject)p.Value.DeepClone());
            return sheet;
        }

        /// <summary>以原生层和锚点区分同格的墙、线、管、设备和物质。</summary>
        private static string Key(JObject item) =>
            (item["layer"] == null ? "#" : "$" + (string)item["layer"]) + ":" + item["x"] + ":" + item["y"];

        /// <summary>遍历实际占地。物质和标记占一格。</summary>
        internal static void Visit(JObject item, System.Action<int,int> visit)
        {
            int x = (int)item["x"], y = (int)item["y"];
            if (item["footprint"] is JArray offsets)
            {
                foreach (var point in offsets) visit(x + (int)point[0], y + (int)point[1]);
            }
            else visit(x,y);
        }

        /// <summary>增补选区，采集器同一物体可命中多个格。</summary>
        internal void Add(JObject item, bool refreshContents = false)
        {
            string key = Key(item);
            if (!refreshContents && Items.TryGetValue(key, out var old) && item["contents"] == null && old["contents"] != null &&
                (string)old["prefab"] == (string)item["prefab"]) item["contents"] = old["contents"].DeepClone();
            Items[key] = item;
            if (Items.Count > MAX_ITEMS) throw new ArgumentException("超过 4096 条记录，请缩小选区");
        }

        /// <summary>仅补选内容物时更新已选同一设备的存储，不隐式选入新建筑。</summary>
        internal bool RefreshContents(JObject item)
        {
            string key=Key(item);
            if(!Items.TryGetValue(key,out var old) || (string)old["prefab"]!=(string)item["prefab"]) return false;
            if(JToken.DeepEquals(old["contents"],item["contents"])) return false;
            var copy=(JObject)old.DeepClone();
            if(item["contents"]==null) copy.Remove("contents");
            else copy["contents"]=item["contents"].DeepClone();
            Items[key]=copy;
            return true;
        }

        /// <summary>按图层移除相交记录，设备始终整件处理。标记单独编辑。</summary>
        internal void Erase(int left, int bottom, int right, int top, HashSet<string> kinds)
        {
            foreach (var entry in Items.ToArray())
            {
                bool hit = false;
                Visit(entry.Value, (x,y) => hit |= x >= left && x <= right && y >= bottom && y <= top);
                if (!hit) continue;
                if (kinds.Contains((string)entry.Value["kind"])) Items.Remove(entry.Key);
                else if (kinds.Contains("matter") && entry.Value["contents"] != null)
                {
                    var copy = (JObject)entry.Value.DeepClone();
                    copy.Remove("contents");
                    Items[entry.Key] = copy;
                }
            }
        }

        /// <summary>同一格再次点击选择原标记，其他格分配空闲编号。</summary>
        internal int Mark(int x, int y)
        {
            foreach (var p in Marks)
                if ((int)p.Value["x"] == x && (int)p.Value["y"] == y) return p.Key;
            if (Marks.Count >= MAX_MARKS) throw new ArgumentException("最多 99 个编号标记");
            int n = 1;
            while (Marks.ContainsKey(n)) n++;
            Marks.Add(n, new JObject { ["number"]=n, ["x"]=x, ["y"]=y, ["note"]="" });
            return n;
        }

        /// <summary>只平移锚点，端口和占地偏移保持相对值。</summary>
        private static JObject Shift(JObject item, int dx, int dy)
        {
            var row = (JObject)item.DeepClone();
            row["x"] = (int)item["x"] + dx;
            row["y"] = (int)item["y"] + dy;
            return row;
        }

        /// <summary>按稳定顺序输出独立文档，无会话、存档、绝对坐标或落地物 ID。</summary>
        internal JObject Export()
        {
            int left = int.MaxValue, bottom = int.MaxValue, right = int.MinValue, top = int.MinValue;
            System.Action<int,int> extend = (x,y) => {
                left = Math.Min(left,x); bottom = Math.Min(bottom,y);
                right = Math.Max(right,x); top = Math.Max(top,y);
            };
            foreach (var row in Items.Values.Concat(Marks.Values))
            {
                extend((int)row["x"],(int)row["y"]);
                Visit(row,extend);
            }
            if (left == int.MaxValue) throw new ArgumentException("请先框选内容或添加标记");
            if (right-left >= MAX_SIDE || top-bottom >= MAX_SIDE) throw new ArgumentException("蓝图长宽不能超过 512 格");
            var items = Items.Values.OrderBy(v => (int)v["y"]).ThenBy(v => (int)v["x"])
                .ThenBy(v => (string)v["layer"], StringComparer.Ordinal);
            return new JObject {
                ["format"]=FORMAT, ["size"]=new JArray(right-left+1,top-bottom+1), ["notes"]=Notes.DeepClone(),
                ["items"]=new JArray(items.Select(v=>Shift(v,-left,-bottom))),
                ["markers"]=new JArray(Marks.Values.Select(v=>Shift(v,-left,-bottom)))
            };
        }

        /// <summary>适用于剪贴板和文件的同一份紧凑文本。</summary>
        internal string Serialize()
        {
            string text = Export().ToString(Formatting.None);
            if (text.Length > MAX_TEXT) throw new ArgumentException("蓝图超出 1 Mi 字符，请分区导出");
            return text;
        }

        /// <summary>检查可为空的文字，不把日期样式的备注转换成时间。</summary>
        private static string Field(JObject o,string key,int max)
        {
            if (o[key]?.Type != JTokenType.String || ((string)o[key]).Length > max)
                throw new ArgumentException("文字无效或过长 " + key);
            return (string)o[key];
        }

        /// <summary>检查数值，拒绝无法用 JSON 表示的浮点数。</summary>
        private static void Measure(JObject row,string key)
        {
            var type = row[key]?.Type;
            if (type != JTokenType.Float && type != JTokenType.Integer) throw new ArgumentException("缺少 " + key);
            double n = (double)row[key];
            if (n < 0 || double.IsInfinity(n) || double.IsNaN(n)) throw new ArgumentException("无效 " + key);
        }

        /// <summary>可选字段也必须是约定的数据结构，避免透传任意深层 JSON。</summary>
        private static void ValidateDetails(JObject row)
        {
            if(row["state"]!=null) Field(row,"state",128);
            if(row["connections"]!=null) McpInput.Int(row,"connections",0,int.MaxValue);
            foreach(var key in new[]{"contents","ports"})
            {
                if(row[key]==null) continue;
                if(!(row[key] is JArray list)) throw new ArgumentException("无效 "+key);
                foreach(JObject entry in list)
                {
                    if(key=="contents")
                    {
                        McpInput.Only(entry,"element","massKg","temperatureK");
                        McpInput.Text(entry,"element"); Measure(entry,"massKg"); Measure(entry,"temperatureK");
                    }
                    else
                    {
                        McpInput.Only(entry,"x","y","medium","direction");
                        McpInput.Int(entry,"x",-MAX_SIDE,MAX_SIDE); McpInput.Int(entry,"y",-MAX_SIDE,MAX_SIDE);
                        McpInput.Text(entry,"medium"); McpInput.Text(entry,"direction");
                    }
                }
            }
            if(row["settings"]!=null)
            {
                if(!(row["settings"] is JObject settings)) throw new ArgumentException("无效设置");
                foreach(var property in settings.Properties())
                {
                    var v=property.Value;
                    if(!(v is JValue) || property.Name.Length>128 || v.ToString().Length>256 ||
                        (v.Type==JTokenType.Float && (double.IsNaN((double)v) || double.IsInfinity((double)v))))
                        throw new ArgumentException("无效设置值");
                }
            }
        }

        /// <summary>严格校验外来的坐标和数组，在独立实例中导入。永不放置建筑或写入原生格。</summary>
        internal static BlueprintSheet Parse(string text,int originX,int originY)
        {
            if (string.IsNullOrWhiteSpace(text) || text.Length > MAX_TEXT) throw new ArgumentException("蓝图文本为空或过长");
            JObject root;
            using (var reader = new JsonTextReader(new StringReader(text)) { DateParseHandling=DateParseHandling.None, MaxDepth=16 })
            {
                root = JObject.Load(reader);
                if (reader.Read()) throw new ArgumentException("蓝图后有多余内容");
            }
            McpInput.Only(root,"format","size","notes","items","markers");
            if ((string)root["format"] != FORMAT || !(root["size"] is JArray size) || size.Count != 2 ||
                size.Any(n=>n.Type != JTokenType.Integer || (int)n<1 || (int)n>MAX_SIDE) ||
                !(root["items"] is JArray items) || !(root["markers"] is JArray marks) ||
                items.Count>MAX_ITEMS || marks.Count>MAX_MARKS || !(root["notes"] is JObject notes))
                throw new ArgumentException("需要有效的 oni.blueprint.v1 蓝图");
            int width=(int)size[0], height=(int)size[1];
            McpInput.Only(notes, Fields);
            foreach (string key in Fields) Field(notes,key,key=="title"?80:2000);
            if(items.Count+marks.Count==0) throw new ArgumentException("蓝图不能为空");
            var occupiedMarks=new HashSet<int>();
            var sheet = new BlueprintSheet { Notes=notes };
            foreach (JObject row in items.Concat(marks))
            {
                McpInput.Int(row,"x",0,width-1);
                McpInput.Int(row,"y",0,height-1);
                if (row.Parent==marks)
                {
                    McpInput.Only(row,"x","y","number","note");
                    int n=McpInput.Int(row,"number",1,999);
                    Field(row,"note",1000);
                    if(!occupiedMarks.Add((int)row["y"]*width+(int)row["x"])) throw new ArgumentException("标记重叠");
                    sheet.Marks.Add(n,Shift(row,originX,originY));
                    continue;
                }
                string kind=McpInput.Text(row,"kind");
                if (!Kinds.Contains(kind)) throw new ArgumentException("未知图层");
                if (kind=="matter")
                {
                    McpInput.Only(row,"kind","x","y","element","massKg","temperatureK","disease","diseaseCount");
                    McpInput.Text(row,"element");
                    if(row["disease"]!=null) Field(row,"disease",128);
                    if(row["diseaseCount"]!=null) McpInput.Int(row,"diseaseCount",0,int.MaxValue);
                    Measure(row,"massKg"); Measure(row,"temperatureK");
                }
                else
                {
                    McpInput.Only(row,"kind","x","y","prefab","layer","orientation","materials","footprint","ports","settings","state","contents","connections");
                    foreach (var key in new[]{"prefab","layer","orientation"}) McpInput.Text(row,key);
                    if (!(row["materials"] is JArray mats) || mats.Any(t=>t.Type!=JTokenType.String) ||
                        !(row["footprint"] is JArray offsets) || offsets.Count<1 || offsets.Count>256 ||
                        offsets.Any(d=>!(d is JArray point) || point.Count!=2 || point.Any(n=>n.Type!=JTokenType.Integer || (int)n < -MAX_SIDE || (int)n>MAX_SIDE)))
                        throw new ArgumentException("材料或占地无效");
                    ValidateDetails(row);
                    Visit(row,(x,y)=>{ if (x<0 || y<0 || x>=width || y>=height) throw new ArgumentException("占地越界"); });
                }
                var shifted=Shift(row,originX,originY);
                sheet.Items.Add(Key(shifted),shifted);
            }
            return sheet;
        }
    }
}
