using System;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>只列已经取到的在途物。空表和未能取得管理器不能混为一谈。</summary>
    internal sealed class ParticleSnapshot
    {
        private readonly bool fallingAvailable, bubblesAvailable;
        private readonly JArray items = new JArray();
        private int visible;
        private bool complete;

        internal static bool Requested(JObject query, int cells)
        {
            var flag = query["particles"];
            if (flag == null) return false;
            if (flag.Type != JTokenType.Boolean) throw new ArgumentException("particles 必须为布尔值");
            if (!(bool)flag) return false;
            if (cells > 128) throw new ArgumentException("particles=true 时至多查询 128 格");
            return true;
        }

        internal ParticleSnapshot(bool falling, bool bubbles)
        {
            fallingAvailable = falling;
            bubblesAvailable = bubbles;
            complete = falling && bubbles;
        }

        internal void VisibleCell() { visible++; }

        internal void Add(int world, int x, int y, bool falling, string element, float kg, float? temperatureK)
        {
            if (kg == 0f) return;
            if (world < 0 || x < 0 || y < 0 || string.IsNullOrEmpty(element) ||
                !(kg > 0f) || float.IsInfinity(kg) || !(falling ? fallingAvailable : bubblesAvailable))
            {
                complete = false;
                return;
            }
            var row = new JObject
            {
                ["world"] = world, ["x"] = x, ["y"] = y, ["kind"] = falling ? "falling" : "bubble",
                ["element"] = element, ["massKg"] = kg
            };
            if (!falling && temperatureK > 0f && !float.IsInfinity(temperatureK.Value))
                row["temperatureK"] = temperatureK.Value;
            items.Add(row);
        }

        internal JObject Result() => new JObject
        {
            ["visibleCells"] = visible, ["fallingAvailable"] = fallingAvailable,
            ["bubblesAvailable"] = bubblesAvailable, ["complete"] = complete, ["items"] = items
        };
    }
}
