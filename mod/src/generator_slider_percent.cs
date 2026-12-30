using System;

namespace Lila.OniMcp
{
    /// <summary>Handles float32 round trips for the native whole-percent generator slider.</summary>
    internal static class GeneratorSliderPercent
    {
        private const float FLOAT32_EPSILON = 1.1920928955078125e-7f;
        private const int MAX_PERCENT = 100;

        /// <summary>Normalize only values within a small float32 rounding bound of an integer percent.</summary>
        internal static float NormalizeReadback(float value)
        {
            if (float.IsNaN(value) || float.IsInfinity(value))
                throw new InvalidOperationException("Native generator slider returned a non-finite percentage");

            float nearest = (float)Math.Round(value, MidpointRounding.AwayFromZero);
            double difference = Math.Abs((double)value - nearest);
            if (nearest >= 0f && nearest <= MAX_PERCENT && difference <= Tolerance(nearest))
                return nearest;

            if (value < 0f || value > MAX_PERCENT)
                throw new InvalidOperationException("Native generator slider returned a percentage outside 0..100");

            return value;
        }

        /// <summary>Compare a native readback with the requested whole percentage after safe normalization.</summary>
        internal static bool MatchesTarget(float value, int targetPercent)
        {
            if (targetPercent < 0 || targetPercent > MAX_PERCENT)
                throw new ArgumentOutOfRangeException(nameof(targetPercent), "Target percentage must be from 0 through 100");
            return NormalizeReadback(value) == targetPercent;
        }

        private static double Tolerance(float expectedPercent)
        {
            // Two float32 relative-error units cover division and multiplication roundoff while staying
            // far below any meaningful change on a slider whose smallest step is one percentage point.
            return 2d * FLOAT32_EPSILON * Math.Max(1d, Math.Abs((double)expectedPercent));
        }
    }
}
