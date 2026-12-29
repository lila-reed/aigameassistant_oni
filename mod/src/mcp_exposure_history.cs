using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>按查询点保存有限份纯数值基线，不持有游戏对象。地图边界改变时丢弃旧样本。</summary>
    internal sealed class ExposureHistory
    {
        private const int Capacity = 32;

        private sealed class Entry
        {
            internal int World;
            internal HashSet<int> Cells;
            internal ExposureFrame First;
            internal string Id;
            internal long Order;
        }

        private readonly Dictionary<int, Entry> entries = new Dictionary<int, Entry>();
        private long order;
        private double lastSeconds;

        internal void Forget(int cell) => entries.Remove(cell);

        internal JObject Observe(int world, int selectedCell, HashSet<int> cells, ExposureFrame frame)
        {
            double now = frame.GameSeconds;
            if (double.IsNaN(now) || double.IsInfinity(now) || now < 0) return null;
            if (now < lastSeconds) entries.Clear();
            lastSeconds = now;
            if (!entries.TryGetValue(selectedCell, out Entry entry) || world != entry.World || !entry.Cells.SetEquals(cells))
            {
                if (entry == null && entries.Count >= Capacity)
                    entries.Remove(entries.OrderBy(p => p.Value.Order).First().Key);
                entries[selectedCell] = entry = new Entry
                {
                    World = world, Cells = new HashSet<int>(cells), First = frame, Id = Guid.NewGuid().ToString("N")
                };
            }
            entry.Order = ++order;
            var result = new JObject
            {
                ["baselineId"] = entry.Id, ["baselineSeconds"] = entry.First.GameSeconds, ["gameSeconds"] = now
            };
            var comparison = entry.First.Compare(frame);
            if (comparison != null) result["comparison"] = comparison;
            return result;
        }
    }
}
