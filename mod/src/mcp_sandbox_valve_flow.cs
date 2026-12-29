using System;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>沙盒专用：只应用已设置的阀目标，保留原生目标值。</summary>
    internal static class SandboxValveFlow
    {
        private const double EPSILON = 0.00001;

        internal static JObject Apply(float requested, float max, Func<float> desired, Func<float> current, System.Action update, int id)
        {
            if (!(requested >= 0 && requested <= max) ||
                Math.Abs(requested * 10000d - Math.Round(requested * 10000d)) > 0.01)
                throw new ArgumentException("Expected native flow range and 0.1 g/s precision");
            float target = desired(), before = current();
            if (!(Math.Abs(target - requested) <= EPSILON))
                throw new ArgumentException("Requested flow does not match the existing desired flow");
            bool changed = !(Math.Abs(before - target) <= EPSILON);
            if (changed) update();
            float after = current(), actualTarget = desired();
            return JObject.FromObject(new { id, changed, previousCurrentFlowKgPerSecond = before,
                currentFlowKgPerSecond = after, desiredFlowKgPerSecond = actualTarget,
                verified = Math.Abs(after - target) <= EPSILON && Math.Abs(actualTarget - target) <= EPSILON });
        }
    }
}
