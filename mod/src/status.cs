using System.Diagnostics;

namespace Lila.OniMcp
{
    /// <summary>只在主线程读取。以进入可用游戏状态后的第一次取样为起点，暂停不计时。</summary>
    internal sealed class SimulationObservation
    {
        private string session;
        private double start;
        private double last;

        internal double Sample(string currentSession, double seconds)
        {
            // 短时卡顿导致状态心跳过期不代表读档。切档或模拟时间回拨才重新计时。
            if (session == null || currentSession != session || seconds < last)
            {
                session = currentSession;
                start = seconds;
            }
            last = seconds;
            return seconds - start;
        }
    }

    /// <summary>只数原生自动化时钟回调。暂停、卡顿或重算线路时，名义延时不一定等于模拟时差。</summary>
    internal sealed class AutomationObservation
    {
        private static int nextEpoch;
        private int epoch;
        private string session;
        private double start, last, seconds;
        private long ticks;
        private bool complete;

        internal void Tick(float interval)
        {
            ticks++;
            if (Valid(interval)) seconds += interval;
            else complete = false;
        }

        private static bool Valid(float interval) => interval > 0 && !float.IsInfinity(interval);

        internal Newtonsoft.Json.Linq.JObject Sample(string currentSession, double time, float interval)
        {
            if (epoch == 0 || currentSession != session || time < last)
            {
                session = currentSession;
                epoch = ++nextEpoch;
                start = time;
                ticks = 0;
                seconds = 0;
                complete = true;
            }
            last = time;
            return new Newtonsoft.Json.Linq.JObject {
                ["epoch"] = epoch,
                ["startTimeSeconds"] = start,
                ["ticks"] = ticks,
                ["nominalSeconds"] = complete && Valid(interval) ? (double?)seconds : null,
                ["tickSeconds"] = Valid(interval) ? (float?)interval : null
            };
        }
    }

    /// <summary>一次采样的不可变数据，不保留 Unity 对象引用。</summary>
    internal sealed class Status
    {
        /// <summary>主线程停滞时避免持续返回过期数据。</summary>
        private const int MAX_AGE_SECONDS = 5;
        /// <summary>单调计时器，不受游戏暂停或系统校时影响。</summary>
        private readonly long sampledAt = Stopwatch.GetTimestamp();
        /// <summary>当前周期，从 1 开始。</summary>
        public readonly int cycle;
        /// <summary>存活复制人数量。</summary>
        public readonly int duplicants;
        /// <summary>全局网格宽度，单位为格。</summary>
        public readonly int width;
        /// <summary>全局网格高度，单位为格。</summary>
        public readonly int height;
        /// <summary>游戏是否暂停。</summary>
        public readonly bool paused;

        /// <summary>游戏窗口是否有焦点。</summary>
        public readonly bool focused;

        /// <summary>从主线程复制本次采样的全部字段。</summary>
        public Status(int cycle, int duplicants, int width, int height, bool paused, bool focused)
        {
            this.cycle = cycle;
            this.duplicants = duplicants;
            this.width = width;
            this.height = height;
            this.paused = paused;
            this.focused = focused;
        }

        /// <summary>判断样本是否已经过期。</summary>
        public bool IsExpired() => Stopwatch.GetTimestamp() - sampledAt >= MAX_AGE_SECONDS * Stopwatch.Frequency;
    }
}
