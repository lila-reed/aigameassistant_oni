using System;
using System.Collections;
using System.Linq;
using System.Reflection;
using System.Collections.Generic;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>原生打印舱流程。读候选只读，打开与取消不接受供给，接受只点当前真实候选。</summary>
    internal static class PrintingPod
    {
        private const BindingFlags INSTANCE = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;

        internal static JObject Readiness()
        {
            Immigration immigration = Immigration.Instance;
            Telepad pad = CurrentTelepad();
            bool operational = pad != null && pad.GetComponent<Operational>() != null && pad.GetComponent<Operational>().IsOperational;
            bool available = immigration != null && immigration.ImmigrantsAvailable && operational &&
                (GameFlowManager.Instance == null || !GameFlowManager.Instance.IsGameOver());
            return new JObject
            {
                ["state"] = available ? "ready" : immigration == null ? "unavailable" : "cooldown",
                ["immigrantsAvailable"] = immigration != null && immigration.ImmigrantsAvailable,
                ["telepadOperational"] = operational,
                ["timeRemaining"] = immigration == null ? (JToken)JValue.CreateNull() : new JValue(immigration.GetTimeRemaining()),
                ["screenOpen"] = VisibleScreen() != null,
                ["accepted"] = false
            };
        }

        internal static JObject ReadVisible(Assembly dss, JObject args)
        {
            McpInput.Only(args);
            JObject state = Readiness();
            if ((string)state["state"] != "ready") return state;
            ImmigrantScreen screen = VisibleScreen();
            if (screen == null)
            {
                state["stage"] = "closed";
                state["candidates"] = new JArray();
                state["candidateCount"] = 0;
                state["sideEffects"] = "read_only";
                return state;
            }
            JObject visible = JObject.FromObject(CompatDss.Read(dss, new JObject()));
            visible["state"] = "ready";
            visible["sideEffects"] = "read_only";
            visible["accepted"] = false;
            return visible;
        }

        internal static JObject Open(JObject args)
        {
            McpInput.Only(args);
            JObject state = Readiness();
            if ((string)state["state"] != "ready") throw new InvalidOperationException("Printing pod is not ready");
            if (VisibleScreen() != null) throw new InvalidOperationException("Printing pod screen is already open");
            Telepad pad = CurrentTelepad();
            if (pad == null) throw new InvalidOperationException("Active-world telepad is unavailable");
            // Same initializer called by the native TelepadSideScreen button. It performs the game's normal offer generation.
            ImmigrantScreen.InitializeImmigrantScreen(pad);
            Game.Instance.Trigger(288942073);
            ImmigrantScreen screen = VisibleScreen();
            if (screen == null) throw new InvalidOperationException("Native printing pod screen did not open");
            return new JObject { ["opened"] = true, ["sideEffects"] = "opened_native_screen_only", ["accepted"] = false };
        }

        internal static JObject Cancel(JObject args)
        {
            McpInput.Only(args);
            ImmigrantScreen screen = VisibleScreen();
            if (screen == null) throw new InvalidOperationException("Printing pod screen is not open");
            screen.OnPressBack();
            return new JObject { ["cancelled"] = VisibleScreen() == null, ["accepted"] = false };
        }

        internal static JObject Accept(Assembly dss, JObject args)
        {
            McpInput.Only(args, "candidateId", "fingerprint");
            int id = McpInput.Int(args, "candidateId", 0, 32);
            string fingerprint = McpInput.Text(args, "fingerprint");
            JObject state = Readiness();
            if ((string)state["state"] != "ready") throw new InvalidOperationException("Printing pod is no longer ready");
            ImmigrantScreen screen = VisibleScreen();
            if (screen == null) throw new InvalidOperationException("Printing pod screen is not open");
            JObject view = JObject.FromObject(CompatDss.Read(dss, new JObject()));
            JObject candidate = (view["candidates"] as JArray)?.OfType<JObject>().SingleOrDefault(item => (int)item["candidateId"] == id);
            if (candidate == null || (string)candidate["kind"] != "duplicant")
                throw new InvalidOperationException("Only a currently displayed duplicant can be accepted");
            if (!String.Equals((string)candidate["fingerprint"], fingerprint, StringComparison.Ordinal))
                throw new InvalidOperationException("Candidate changed or expired. Read the visible offers again.");

            IList containers = GetContainers(screen);
            if (id >= containers.Count || !(containers[id] is CharacterContainer container) || container.Stats == null)
                throw new InvalidOperationException("Candidate is no longer a visible duplicant");
            if (screen.IsSelected(container.Stats)) throw new InvalidOperationException("Candidate is already selected");
            KToggle select = GetField(container, "selectButton") as KToggle;
            KButton proceed = GetField(screen, "proceedButton") as KButton;
            if (select == null || !select.IsInteractable()) throw new InvalidOperationException("Native candidate selection is unavailable");
            if (proceed == null) throw new InvalidOperationException("Native proceed button is unavailable");
            select.Click();
            if (!screen.IsSelected(container.Stats)) throw new InvalidOperationException("Native candidate selection did not apply");
            if (!proceed.isInteractable)
            {
                select.Click();
                throw new InvalidOperationException("Native proceed button did not become available");
            }
            proceed.SignalClick(KKeyCode.Mouse0);
            return new JObject { ["accepted"] = VisibleScreen() == null, ["candidateId"] = id,
                ["sideEffects"] = "native_accept_started",
                ["cooldownAdvanced"] = Immigration.Instance != null && !Immigration.Instance.ImmigrantsAvailable };
        }

        private static Telepad CurrentTelepad()
        {
            if (ClusterManager.Instance == null || ClusterManager.Instance.activeWorld == null) return null;
            GameObject telepad = GameUtil.GetTelepad(ClusterManager.Instance.activeWorld.id);
            return telepad == null ? null : telepad.GetComponent<Telepad>();
        }

        private static ImmigrantScreen VisibleScreen()
        {
            ImmigrantScreen screen = ImmigrantScreen.instance;
            return screen != null && screen.gameObject != null && screen.gameObject.activeInHierarchy ? screen : null;
        }

        private static IList GetContainers(CharacterSelectionController screen)
        {
            object value = GetField(screen, "containers");
            IList raw = value as IList ?? throw new InvalidOperationException("Native candidate list is unavailable");
            var visible = new List<object>();
            foreach (object entry in raw)
            {
                Component component = entry as Component;
                if (component != null && component.gameObject != null && component.gameObject.activeInHierarchy)
                    visible.Add(entry);
            }
            return visible;
        }

        private static object GetField(object instance, string name)
        {
            for (Type type = instance.GetType(); type != null; type = type.BaseType)
            {
                FieldInfo field = type.GetField(name, INSTANCE | BindingFlags.DeclaredOnly);
                if (field != null) return field.GetValue(instance);
            }
            return null;
        }
    }
}
