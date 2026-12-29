using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>按原生建筑定义解析朝向，并用游戏 helper 转换格偏移。</summary>
    internal static class BuildOrientation
    {
        /// <summary>获取建筑定义允许的具体朝向，不包含枚举哨兵值。</summary>
        internal static Orientation[] Permitted(BuildingDef def)
        {
            if (def == null) throw new ArgumentNullException(nameof(def));
            switch (def.PermittedRotations)
            {
                case PermittedRotations.Unrotatable:
                    return new[] { Orientation.Neutral };
                case PermittedRotations.R90:
                    return new[] { Orientation.Neutral, Orientation.R90 };
                case PermittedRotations.R360:
                    return new[] { Orientation.Neutral, Orientation.R90, Orientation.R180, Orientation.R270 };
                case PermittedRotations.FlipH:
                    return new[] { Orientation.Neutral, Orientation.FlipH };
                case PermittedRotations.FlipV:
                    return new[] { Orientation.Neutral, Orientation.FlipV };
                default:
                    throw new InvalidOperationException("Unknown native building rotation permission");
            }
        }

        /// <summary>读取严格区分大小写的原生朝向名，并拒绝未许可值。</summary>
        internal static Orientation Parse(BuildingDef def, JToken token)
        {
            Orientation orientation = Orientation.Neutral;
            if (token != null)
            {
                string name = token.Type == JTokenType.String ? (string)token : null;
                if (name == null ||
                    !Enum.TryParse(name, false, out orientation) ||
                    !Enum.IsDefined(typeof(Orientation), orientation) ||
                    orientation == Orientation.NumRotations ||
                    !string.Equals(Enum.GetName(typeof(Orientation), orientation), name, StringComparison.Ordinal))
                    throw new ArgumentException("Expected an exact native orientation name");
            }
            if (!Permitted(def).Contains(orientation))
                throw new ArgumentException("Orientation is not permitted by this building");
            return orientation;
        }

        /// <summary>设置独立预览实例的朝向；不会写入共享建筑定义或预制体。</summary>
        internal static void SetPreview(UnityEngine.GameObject preview, BuildingDef def, Orientation orientation)
        {
            if (preview == null) throw new ArgumentNullException(nameof(preview));
            if (!Permitted(def).Contains(orientation))
                throw new ArgumentException("Orientation is not permitted by this building");

            var rotatable = preview.GetComponent<Rotatable>();
            if (rotatable == null)
            {
                if (orientation != Orientation.Neutral)
                    throw new InvalidOperationException("Building preview has no native Rotatable component");
                return;
            }
            if (orientation != Orientation.Neutral && rotatable.permittedRotations != def.PermittedRotations)
                throw new InvalidOperationException("Building definition and preview rotation permissions differ");
            rotatable.SetOrientation(orientation);
        }

        /// <summary>调用游戏原生旋转 helper 转换一个偏移。</summary>
        internal static CellOffset Rotate(CellOffset offset, Orientation orientation)
        {
            return Rotatable.GetRotatedCellOffset(offset, orientation);
        }

        /// <summary>将一组原生格偏移转换为指定朝向。</summary>
        internal static CellOffset[] Rotate(IEnumerable<CellOffset> offsets, Orientation orientation)
        {
            return offsets.Select(offset => Rotate(offset, orientation)).ToArray();
        }

        /// <summary>序列化单个偏移供蓝图结果使用。</summary>
        internal static JObject Offset(CellOffset offset, Orientation orientation)
        {
            var rotated = Rotate(offset, orientation);
            return new JObject { ["x"] = rotated.x, ["y"] = rotated.y };
        }

        /// <summary>序列化偏移列表供蓝图结果使用。</summary>
        internal static JArray Offsets(IEnumerable<CellOffset> offsets, Orientation orientation)
        {
            return new JArray(Rotate(offsets, orientation).Select(offset => Offset(offset, Orientation.Neutral)));
        }

        /// <summary>普通门没有控制口，只有需要控制输入的门才要求这组偏移。</summary>
        internal static T[][] GateOffsets<T>(T[] inputs, T[] outputs,
            T[] controls, bool requiresControl, out bool reliable)
        {
            reliable = inputs?.Length > 0 && outputs?.Length > 0 && (!requiresControl || controls?.Length > 0);
            return new[] { inputs ?? Array.Empty<T>(), outputs ?? Array.Empty<T>(), controls ?? Array.Empty<T>() };
        }

        /// <summary>读取预览上原生逻辑端口偏移；无法确认来源时将 reliable 设为 false。</summary>
        internal static CellOffset[][] LogicPortOffsets(BuildingDef def, out bool reliable)
        {
            var preview = def?.BuildingPreview;
            var logicPorts = preview == null ? null : preview.GetComponent<LogicPorts>();
            if (logicPorts != null)
            {
                reliable = true;
                return new[]
                {
                    (logicPorts.inputPortInfo ?? Array.Empty<LogicPorts.Port>()).Select(port => port.cellOffset).ToArray(),
                    (logicPorts.outputPortInfo ?? Array.Empty<LogicPorts.Port>()).Select(port => port.cellOffset).ToArray(),
                    Array.Empty<CellOffset>()
                };
            }

            var gate = preview == null ? null : preview.GetComponent<LogicGateBase>();
            if (gate != null)
                return GateOffsets(gate.inputPortOffsets, gate.outputPortOffsets, gate.controlPortOffsets,
                    gate.RequiresControlInputs, out reliable);

            var declaredInputs = def?.LogicInputPorts;
            var declaredOutputs = def?.LogicOutputPorts;
            reliable = (declaredInputs != null && declaredInputs.Count > 0) || (declaredOutputs != null && declaredOutputs.Count > 0);
            return new[]
            {
                declaredInputs == null ? Array.Empty<CellOffset>() : declaredInputs.Select(port => port.cellOffset).ToArray(),
                declaredOutputs == null ? Array.Empty<CellOffset>() : declaredOutputs.Select(port => port.cellOffset).ToArray(),
                Array.Empty<CellOffset>()
            };
        }
    }
}
