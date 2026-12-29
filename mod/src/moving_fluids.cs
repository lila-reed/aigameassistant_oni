using System.Collections.Generic;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>只在显式查询的可见格读取原生管理器，没有逐帧钩子。</summary>
    internal sealed class MovingFluids
    {
        private readonly FallingWater falling = FallingWater.instance;
        private readonly BubbleManager bubbles = BubbleManager.instance;
        private readonly List<BubbleManager.CellBubbleInfo> inCell = new List<BubbleManager.CellBubbleInfo>();
        private readonly ParticleSnapshot Sample;

        internal MovingFluids()
        {
            Sample = new ParticleSnapshot(falling != null, bubbles != null);
        }

        internal JObject Result()
        {
            var result = Sample.Result();
            FallingTemperatures.Attach(falling, (JArray)result["items"]);
            return result;
        }

        internal void ReadVisible(int cell, int x, int y)
        {
            int world = Grid.WorldIdx[cell];
            Sample.VisibleCell();
            if (falling != null)
            {
                foreach (var pair in falling.GetInfo(cell))
                {
                    var elements = ElementLoader.elements;
                    var e = pair.Key >= 0 && pair.Key < elements.Count ? elements[pair.Key] : null;
                    Sample.Add(world, x, y, true, e != null && e.idx == pair.Key ? e.id.ToString() : null, pair.Value, null);
                }
            }
            if (bubbles == null) return;
            bubbles.GetBubblesInCell(cell, inCell);
            foreach (var bubble in inCell)
                Sample.Add(world, x, y, false, bubble.element.ToString(), bubble.totalMass, bubble.averageTemperature);
        }
    }
}
