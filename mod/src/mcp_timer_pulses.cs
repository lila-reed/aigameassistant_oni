using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>从已观察的起始电平算真实边沿。调用次数和设备确认另计。</summary>
    internal sealed class TimerPulseTotals
    {
        private bool previous;
        private int? began;
        private long greenEdges, redEdges, greenInOneFrame;

        internal TimerPulseTotals(bool initialGreen) { previous = initialGreen; }

        internal void Signal(bool green, int frame)
        {
            if (previous == green) return;
            previous = green;
            if (green)
            {
                greenEdges++;
                began = frame;
            }
            else
            {
                redEdges++;
                if (began == frame) greenInOneFrame++;
                began = null;
            }
        }

        internal JObject Snapshot() => new JObject {
            ["greenEdges"] = greenEdges,
            ["redEdges"] = redEdges,
            ["greenInOneFrame"] = greenInOneFrame
        };
    }
}
