using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>实体分组先剔除不在目标范围内的实例，分页的 total 只统计通过筛选的记录。</summary>
    internal readonly struct EntityFilter
    {
        internal readonly int? World;
        internal readonly string Prefab;

        internal EntityFilter(string group, JObject query)
        {
            bool filterable = group == "items" || group == "food" || group == "eggs" ||
                              group == "critters" || group == "plants";
            if (filterable) McpInput.Only(query, "group", "offset", "limit", "id", "prefab", "world");
            else McpInput.Only(query, "group", "offset", "limit", "id");
            Prefab = query["prefab"] == null ? null : McpInput.Text(query, "prefab");
            World = query["world"] == null ? (int?)null : McpInput.Int(query, "world", 0, 254);
        }

        internal bool Matches(string prefab) => Prefab == null || string.Equals(Prefab, prefab, StringComparison.Ordinal);
        internal bool Includes(int world) => !World.HasValue || World.Value == world;
    }

    /// <summary>指定预制件的一次可见库存。预留使用物件单位，只报涉及几堆，不能一律从千克数扣除。</summary>
    internal static class StackInventory
    {
        internal static JObject Summarize(List<JObject> rows)
        {
            var locations = new JArray();
            foreach (var group in rows.GroupBy(r => (string)r["location"]).OrderBy(g => g.Key, StringComparer.Ordinal))
            {
                int count = 0, reserved = 0, invalid = 0;
                double kg = 0, measured = 0, kgK = 0;
                foreach (JObject item in group)
                {
                    count++;
                    if ((double?)item["reservedAmount"] > 0) reserved++;
                    double? m = (double?)item["massKg"];
                    if (!m.HasValue || double.IsNaN(m.Value) || double.IsInfinity(m.Value) || m.Value < 0)
                    {
                        invalid++;
                        continue;
                    }
                    kg += m.Value;
                    double? k = (double?)item["temperatureK"];
                    if (!k.HasValue || !(k.Value > 0) || double.IsInfinity(k.Value)) continue;
                    measured += m.Value;
                    kgK += m.Value * k.Value;
                }
                locations.Add(JObject.FromObject(new {
                    location = group.Key, count, reservedStacks = reserved, unknownMassStacks = invalid,
                    massKg = kg, measuredKg = measured, massWeightedK = measured > 0 ? (double?)(kgK / measured) : null
                }));
            }
            return new JObject { ["byLocation"] = locations };
        }
    }
}
