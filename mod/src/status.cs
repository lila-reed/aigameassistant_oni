using System.Diagnostics;

namespace Lila.OniMcp
{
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
