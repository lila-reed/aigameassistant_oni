using System;
using System.Runtime.CompilerServices;
using HarmonyLib;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>只跟踪已查询的计时传感器和计量阀。信号边沿、复位调用与实际交付是不同证据。</summary>
    internal static class TimerObserver
    {
        private sealed class Sample
        {
            internal readonly string Id = Guid.NewGuid().ToString("N");
            internal readonly double Start = GameClock.Instance.GetTimeAsDouble();
            internal TimerPulseTotals Timer;
            internal long Resets;
            internal JObject Read()
            {
                var row = Timer == null ? new JObject { ["resetCalls"] = Resets } : Timer.Snapshot();
                row["meterId"] = Id;
                row["startGameSeconds"] = Start;
                row["gameSeconds"] = GameClock.Instance.GetTimeAsDouble();
                return row;
            }
        }

        private static ConditionalWeakTable<LogicTimerSensor, Sample> timers = new ConditionalWeakTable<LogicTimerSensor, Sample>();
        private static ConditionalWeakTable<LimitValve, Sample> valves = new ConditionalWeakTable<LimitValve, Sample>();
        private static bool available;

        internal static void Install()
        {
            if (available) return;
            try
            {
                var toggle = AccessTools.Method(typeof(LogicTimerSensor), "OnSwitchToggled", new[] { typeof(bool) });
                var reset = AccessTools.Method(typeof(LimitValve), "ResetAmount", Type.EmptyTypes);
                if (toggle == null || reset == null) throw new MissingMethodException("Timer or meter observer");
                var owner = new Harmony("Lila.OniMcp.TimerObserver");
                owner.Patch(toggle, postfix: new HarmonyMethod(AccessTools.Method(typeof(TimerObserver), nameof(Toggle))));
                owner.Patch(reset, postfix: new HarmonyMethod(AccessTools.Method(typeof(TimerObserver), nameof(OnReset))));
                available = true;
            }
            catch (Exception e) { Disable(e); }
        }

        internal static void Reset()
        {
            timers = new ConditionalWeakTable<LogicTimerSensor, Sample>();
            valves = new ConditionalWeakTable<LimitValve, Sample>();
        }

        private static void Disable(Exception e)
        {
            available = false;
            Reset();
            Debug.LogWarning("[Lila.OniMcp] timer observer disabled: " + e.GetType().Name);
        }

        private static void Toggle(LogicTimerSensor __instance, bool __0)
        {
            try
            {
                if (available && timers.TryGetValue(__instance, out var m))
                    m.Timer.Signal(__0, Time.frameCount);
            }
            catch (Exception e) { Disable(e); }
        }

        private static void OnReset(LimitValve __instance)
        {
            try
            {
                if (available && valves.TryGetValue(__instance, out var m)) m.Resets++;
            }
            catch (Exception e) { Disable(e); }
        }

        internal static void Attach(JObject fields, LogicTimerSensor timer)
        {
            if (available && GameClock.Instance != null)
                fields["observation"] = timers.GetValue(timer,
                    t => new Sample { Timer = new TimerPulseTotals(t.IsSwitchedOn) }).Read();
        }

        internal static void Attach(JObject fields, LimitValve valve)
        {
            if (available && GameClock.Instance != null)
                fields["observation"] = valves.GetValue(valve, t => new Sample()).Read();
        }
    }
}
