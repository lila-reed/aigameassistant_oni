using System;
using System.Collections.Generic;
using UnityEngine;
using UnityEngine.EventSystems;
using UnityEngine.UI;

namespace Lila.OniMcp
{
    /// <summary>全屏地图交互层。所有选区用一个网格绘制，不向游戏格插入对象。</summary>
    public sealed class BlueprintCanvas : MaskableGraphic, IPointerDownHandler, IDragHandler, IPointerUpHandler, IScrollHandler
    {
        /// <summary>半透明格子颜色，包含不同选区之间的空洞。</summary>
        private static readonly Color32 Selected = new Color32(68,220,191,87);
        private static readonly Color32 Outline = new Color32(162,255,230,255);
        private static readonly Color32 Removing = new Color32(255,107,124,255);
        /// <summary>去重后的占地，原生坐标。</summary>
        internal readonly HashSet<Vector2Int> Cells = new HashSet<Vector2Int>();
        /// <summary>编号标注和对应的格中心。</summary>
        internal readonly Dictionary<RectTransform, Vector2Int> Pins = new Dictionary<RectTransform, Vector2Int>();
        /// <summary>场景窗口只处理收笔后的矩形。</summary>
        internal System.Action<Vector2Int,Vector2Int> Commit;
        /// <summary>当前操作类型。</summary>
        internal string Mode;
        /// <summary>拖动中显示格数。</summary>
        internal System.Action<string> Hint;
        /// <summary>绝对区域模式松开后仍描边。</summary>
        internal RectInt? Selection;
        /// <summary>拖动起点与终点。</summary>
        private Vector2Int start,end;
        private bool dragging;
        /// <summary>上次换算使用的相机和画布信息。</summary>
        private Vector2 center, extent;
        private float zoom;
        /// <summary>地图格在 UI 中的尺寸。</summary>
        private float unit;

        /// <summary>按世界相机正交投影映射到屏幕，避免依赖 UI 缩放倍率。</summary>
        internal static Vector2 ScreenPoint(int x,int y)
        {
            var camera=CameraController.Instance;
            Vector2 position=camera.transform.position;
            return new Vector2(Screen.width,Screen.height)*0.5f +
                (new Vector2(x+0.5f,y+0.5f)-position)*(Screen.height/(2*camera.OrthographicSize));
        }

        /// <summary>指针为左下原点的屏幕像素。</summary>
        private static Vector2Int Cell(Vector2 position)
        {
            var camera=CameraController.Instance;
            var world=(Vector2)camera.transform.position +
                (position-new Vector2(Screen.width,Screen.height)*0.5f)*(2*camera.OrthographicSize/Screen.height);
            return new Vector2Int(Mathf.FloorToInt(world.x),Mathf.FloorToInt(world.y));
        }

        /// <summary>框选仅由在地图层开始的左键发起。</summary>
        public void OnPointerDown(PointerEventData data)
        {
            dragging=data.button==PointerEventData.InputButton.Left;
            if (dragging) { start=end=Cell(data.position); SetVerticesDirty(); }
        }
        /// <summary>实时预览，无原生写入。中键平移镜头。</summary>
        public void OnDrag(PointerEventData data)
        {
            var camera=CameraController.Instance;
            if (data.button==PointerEventData.InputButton.Middle)
            {
                var pos=camera.transform.position-(Vector3)data.delta*(2*camera.OrthographicSize/Screen.height);
                camera.SetTargetPos(pos,camera.OrthographicSize,false);
            }
            if (!dragging) return;
            end=Cell(data.position);
            Hint?.Invoke(Mode=="mark" ? "标记 · "+end.x+", "+end.y :
                (1+Math.Abs(end.x-start.x))+" × "+(1+Math.Abs(end.y-start.y))+" 格   ·   松开确认");
            SetVerticesDirty();
        }
        /// <summary>松开后委托给同一份草稿。</summary>
        public void OnPointerUp(PointerEventData data)
        {
            if (!dragging || data.button!=PointerEventData.InputButton.Left) return;
            dragging=false;
            SetVerticesDirty();
            Commit?.Invoke(start,Cell(data.position));
        }
        /// <summary>在编辑器内缩放世界。</summary>
        public void OnScroll(PointerEventData data)
        {
            var camera=CameraController.Instance;
            camera.SetTargetPos(camera.transform.position,Mathf.Clamp(camera.OrthographicSize*Mathf.Pow(0.85f,data.scrollDelta.y),2f,60f),false);
        }
        /// <summary>跟随相机移动、缩放和分辨率变化。</summary>
        private void LateUpdate()
        {
            if (CameraController.Instance==null) return;
            var camera=CameraController.Instance;
            var pos=(Vector2)camera.transform.position;
            if (pos==center && camera.OrthographicSize==zoom && extent==rectTransform.rect.size) return;
            center=pos; zoom=camera.OrthographicSize; extent=rectTransform.rect.size;
            Refresh();
        }
        /// <summary>重建标注的屏幕位置与选区图形。</summary>
        internal void Refresh()
        {
            unit=extent.y / Mathf.Max(0.01f,2*zoom);
            foreach (var pin in Pins)
            {
                pin.Key.anchoredPosition = ((Vector2)pin.Value + Vector2.one*0.5f-center)*unit;
                pin.Key.localScale=Vector3.one*Mathf.Clamp(unit/pin.Key.rect.width,0.55f,1f);
            }
            SetVerticesDirty();
        }
        /// <summary>构造单色矩形。</summary>
        private static void Quad(VertexHelper vh,float x,float y,float w,float h,Color32 color)
        {
            int i=vh.currentVertCount;
            vh.AddVert(new Vector3(x,y),color,Vector2.zero);
            vh.AddVert(new Vector3(x,y+h),color,Vector2.zero);
            vh.AddVert(new Vector3(x+w,y+h),color,Vector2.zero);
            vh.AddVert(new Vector3(x+w,y),color,Vector2.zero);
            vh.AddTriangle(i,i+1,i+2); vh.AddTriangle(i,i+2,i+3);
        }
        /// <summary>相邻格留出细缝，框选期间绘制即时边界。</summary>
        protected override void OnPopulateMesh(VertexHelper vh)
        {
            vh.Clear();
            if (unit<=0) return;
            var bounds=rectTransform.rect;
            Quad(vh,bounds.xMin,bounds.yMin,bounds.width,bounds.height,new Color32(0,0,0,1));
            var origin=bounds.center-center*unit;
            foreach (var cell in Cells)
            {
                var p=origin+(Vector2)cell*unit;
                if (vh.currentVertCount>64000) break;
                Quad(vh,p.x,p.y,Mathf.Max(1,unit-1),Mathf.Max(1,unit-1),Selected);
            }
            if (!dragging && !Selection.HasValue) return;
            var from=Mode=="mark" ? end : start;
            var low=dragging ? Vector2Int.Min(from,end) : Selection.Value.position;
            var span=dragging ? Vector2Int.Max(from,end)-low+Vector2Int.one : Selection.Value.size;
            var corner=origin+(Vector2)low*unit;
            float x=corner.x,y=corner.y,w=span.x*unit,h=span.y*unit;
            if (Mode=="range") Quad(vh,x,y,w,h,new Color32(68,220,191,46));
            var color=Mode=="erase" ? Removing : Outline;
            Quad(vh,x,y,w,2,color); Quad(vh,x,y+h-2,w,2,color);
            Quad(vh,x,y,2,h,color); Quad(vh,x+w-2,y,2,h,color);
        }
    }
}
