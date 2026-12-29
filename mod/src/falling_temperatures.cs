using System;
using System.Collections;
using System.Collections.Generic;
using System.Reflection;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>仅在查到落液的显式颗粒查询里，按同帧位置将原生温度与可见格的 GetInfo 对上。</summary>
    internal static class FallingTemperatures
    {
        private const BindingFlags Instance = BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public;
        private static readonly FieldInfo physics = typeof(FallingWater).GetField("physics", Instance);
        private static readonly FieldInfo particles = typeof(FallingWater).GetField("particleProperties", Instance);
        private static readonly FieldInfo position = ItemField(physics, "position");
        private static readonly FieldInfo element = ItemField(particles, "elementIdx");
        private static readonly FieldInfo mass = ItemField(particles, "mass");
        private static readonly FieldInfo temperature = ItemField(particles, "temperature");

        private static FieldInfo ItemField(FieldInfo list, string field)
        {
            var args = list?.FieldType.GetGenericArguments();
            return args != null && args.Length == 1 ? args[0].GetField(field, Instance) : null;
        }

        internal static void Attach(FallingWater manager, JArray rows)
        {
            if (manager == null || position == null || element == null || mass == null || temperature == null) return;
            // 目标只来自已揭示的原生质量记录。区域没有落液时跳过颗粒列表。
            var targets = new Dictionary<int, Dictionary<string, DropletHeat>>();
            foreach (JObject row in rows)
            {
                if ((string)row["kind"] != "falling") continue;
                int cell = Grid.XYToCell((int)row["x"], (int)row["y"]);
                if (!targets.TryGetValue(cell, out var group))
                    targets[cell] = group = new Dictionary<string, DropletHeat>(StringComparer.Ordinal);
                group[(string)row["element"]] = new DropletHeat();
            }
            if (targets.Count == 0) return;
            try
            {
                if (!(physics.GetValue(manager) is IList positions) || !(particles.GetValue(manager) is IList values) ||
                    positions.Count != values.Count) return;
                for (int i = 0; i < positions.Count; i++)
                {
                    if (!(position.GetValue(positions[i]) is Vector2 point)) return;
                    int cell = Grid.PosToCell(point);
                    if (!targets.TryGetValue(cell, out var group)) continue;
                    var v = values[i];
                    if (!(element.GetValue(v) is ushort id) || id >= ElementLoader.elements.Count) return;
                    var e = ElementLoader.elements[id];
                    if (e == null || e.idx != id || !group.TryGetValue(e.id.ToString(), out var reading)) continue;
                    if (!(mass.GetValue(v) is float kg) || !(temperature.GetValue(v) is float kelvin)) return;
                    reading.Include(kg, kelvin);
                }
            }
            catch (Exception)
            {
                // 上游更改内部结构时，仍可独立使用公开 GetInfo 提供的质量。
                return;
            }
            foreach (JObject row in rows)
            {
                if ((string)row["kind"] != "falling") continue;
                int cell = Grid.XYToCell((int)row["x"], (int)row["y"]);
                targets[cell][(string)row["element"]].Attach(row);
            }
        }
    }
}
