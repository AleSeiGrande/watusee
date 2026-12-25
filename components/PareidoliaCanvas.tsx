'use client';

import { useState, useRef, useEffect } from 'react';
import { Upload, Eraser, Undo, Save, Trash2, Pencil, Circle, Square, Triangle, X, PaintBucket, Droplets, Minus, ZoomIn, ZoomOut, Hand, Maximize2 } from 'lucide-react';
import { useT } from '@/lib/i18n/context';

interface PareidoliaCanvasProps {
  onSave: (originalDataUrl: string, drawingDataUrl: string) => void;
  initialImage?: string;
}

type Tool = 'brush' | 'eraser' | 'line' | 'circle' | 'rect' | 'triangle' | 'fill';

type ShapeType = 'line' | 'circle' | 'rect' | 'triangle';

interface ShapeObject {
  id: string;
  type: ShapeType;
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  lineWidth: number;
  fill?: string;
}

interface HistorySnapshot {
  brush: ImageData;
  shapes: ShapeObject[];
}

const HANDLE_HIT = 10;
const MAX_HISTORY = 30;
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 4;
const ZOOM_STEP = 0.25;
const clampZoom = (z: number) =>
  Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(z * 100) / 100));

export default function PareidoliaCanvas({ onSave, initialImage }: PareidoliaCanvasProps) {
  const t = useT();
  const [image, setImage] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const bgImageRef = useRef<HTMLImageElement | null>(null);
  const brushCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [zoom, setZoom] = useState(1);
  const [baseSize, setBaseSize] = useState({ w: 0, h: 0 });
  const [panMode, setPanMode] = useState(false);
  const isPanningRef = useRef(false);
  const panStartRef = useRef({ x: 0, y: 0, left: 0, top: 0 });
  const spacePressedRef = useRef(false);

  const [tool, setTool] = useState<Tool>('brush');
  const [color, setColor] = useState('#6B4EFF');
  const [brushSize, setBrushSize] = useState(5);
  const [fillEnabled, setFillEnabled] = useState(false);

  const PRESET_COLORS = ['#FF0000', '#FF6B00', '#FFD700', '#00FF00', '#00BFFF', '#6B4EFF', '#FF69B4', '#FFFFFF', '#888888', '#000000'];

  const historyRef = useRef<HistorySnapshot[]>([]);
  const shapesRef = useRef<ShapeObject[]>([]);
  const selectedIdRef = useRef<string | null>(null);
  const isDrawingRef = useRef(false);
  const isCreatingRef = useRef(false);
  const createStartRef = useRef({ x: 0, y: 0 });
  const isResizingRef = useRef(false);
  const resizeHandleRef = useRef('');
  const resizeOrigRef = useRef<ShapeObject | null>(null);
  const resizeStartRef = useRef({ x: 0, y: 0 });

  // Force re-render for UI
  const [, forceRender] = useState(0);
  const rerender = () => forceRender(n => n + 1);
  const [selectedShapeId, setSelectedShapeId] = useState<string | null>(null);

  const nextId = useRef(1);
  const genId = () => `s${nextId.current++}`;

  // --- Coordinate helpers ---
  const getPos = (e: React.MouseEvent | React.TouchEvent | MouseEvent | TouchEvent) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const pt = 'touches' in e ? (e.touches[0] ?? e.changedTouches[0]) : e;
    if (!pt) return { x: 0, y: 0 };
    return {
      x: (pt.clientX - rect.left) * (canvas.width / rect.width),
      y: (pt.clientY - rect.top) * (canvas.height / rect.height),
    };
  };

  const handlesFor = (shape: ShapeObject) => {
    const { x, y, width: w, height: h } = shape;
    if (shape.type === 'line') {
      return [
        { id: 'start', x, y },
        { id: 'end', x: x + w, y: y + h },
      ];
    }
    return [
      { id: 'tl', x, y },
      { id: 'tr', x: x + w, y },
      { id: 'bl', x, y: y + h },
      { id: 'br', x: x + w, y: y + h },
    ];
  };

  const hitHandle = (mx: number, my: number, shape: ShapeObject) => {
    const hs = HANDLE_HIT;
    for (const c of handlesFor(shape)) {
      if (Math.abs(mx - c.x) < hs && Math.abs(my - c.y) < hs) return c.id;
    }
    return null;
  };

  const hitShape = (mx: number, my: number, shape: ShapeObject) => {
    const { x, y, width: w, height: h } = shape;
    if (shape.type === 'line') {
      const x2 = x + w, y2 = y + h;
      const dx = x2 - x, dy = y2 - y;
      const lenSq = dx * dx + dy * dy;
      const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((mx - x) * dx + (my - y) * dy) / lenSq));
      const px = x + t * dx, py = y + t * dy;
      const tolerance = Math.max(shape.lineWidth / 2 + 6, 10);
      return (mx - px) ** 2 + (my - py) ** 2 <= tolerance * tolerance;
    }
    if (shape.type === 'rect') {
      return mx >= Math.min(x, x + w) && mx <= Math.max(x, x + w) &&
             my >= Math.min(y, y + h) && my <= Math.max(y, y + h);
    }
    if (shape.type === 'circle') {
      const cx = x + w / 2, cy = y + h / 2;
      const r = Math.min(Math.abs(w), Math.abs(h)) / 2;
      return (mx - cx) ** 2 + (my - cy) ** 2 <= r * r;
    }
    if (shape.type === 'triangle') {
      const x1 = x + w / 2, y1 = y;
      const x2 = x, y2 = y + h;
      const x3 = x + w, y3 = y + h;
      const d1 = (mx - x2) * (y1 - y2) - (x1 - x2) * (my - y2);
      const d2 = (mx - x3) * (y2 - y3) - (x2 - x3) * (my - y3);
      const d3 = (mx - x1) * (y3 - y1) - (x3 - x1) * (my - y1);
      const neg = (d1 < 0) || (d2 < 0) || (d3 < 0);
      const pos = (d1 > 0) || (d2 > 0) || (d3 > 0);
      return !(neg && pos);
    }
    return false;
  };

  // --- Drawing functions ---
  const paintCanvas = (previewShape?: ShapeObject | null) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Background image
    if (bgImageRef.current) {
      ctx.drawImage(bgImageRef.current, 0, 0, canvas.width, canvas.height);
    }

    // Brush layer
    if (brushCanvasRef.current) {
      ctx.drawImage(brushCanvasRef.current, 0, 0);
    }

    // Shapes
    for (const s of shapesRef.current) {
      drawShape(ctx, s);
    }

    // Preview shape (during creation)
    if (previewShape) {
      drawShape(ctx, previewShape);
    }

    // Selection handles
    const selId = selectedIdRef.current;
    if (selId && !previewShape) {
      const shape = shapesRef.current.find(s => s.id === selId);
      if (shape) drawHandles(ctx, shape);
    }
  };

  const drawShape = (ctx: CanvasRenderingContext2D, s: ShapeObject) => {
    ctx.save();
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.lineWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const { x, y, width: w, height: h } = s;

    const doFill = s.fill && s.fill !== 'transparent';

    const drawPath = () => {
      if (s.type === 'line') {
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + w, y + h);
        ctx.stroke();
      } else if (s.type === 'rect') {
        if (doFill) { ctx.fillStyle = s.fill!; ctx.fillRect(x, y, w, h); }
        ctx.strokeRect(x, y, w, h);
      } else if (s.type === 'circle') {
        const cx = x + w / 2, cy = y + h / 2;
        const r = Math.min(Math.abs(w), Math.abs(h)) / 2;
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(r, 1), 0, Math.PI * 2);
        if (doFill) { ctx.fillStyle = s.fill!; ctx.fill(); }
        ctx.stroke();
      } else if (s.type === 'triangle') {
        ctx.beginPath();
        ctx.moveTo(x + w / 2, y);
        ctx.lineTo(x, y + h);
        ctx.lineTo(x + w, y + h);
        ctx.closePath();
        if (doFill) { ctx.fillStyle = s.fill!; ctx.fill(); }
        ctx.stroke();
      }
    };
    drawPath();
    ctx.restore();
  };

  const drawHandles = (ctx: CanvasRenderingContext2D, s: ShapeObject) => {
    const corners = handlesFor(s);
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#6B4EFF';
    ctx.lineWidth = 2;
    for (const c of corners) {
      ctx.fillRect(c.x - 4, c.y - 4, 8, 8);
      ctx.strokeRect(c.x - 4, c.y - 4, 8, 8);
    }
  };

  // --- Brush layer ---
  const initBrushCanvas = (w: number, h: number) => {
    if (!brushCanvasRef.current) {
      brushCanvasRef.current = document.createElement('canvas');
    }
    brushCanvasRef.current.width = w;
    brushCanvasRef.current.height = h;
    historyRef.current = [];
  };

  // Guarda un snapshot completo (trazos + figuras) para poder deshacer cualquier acción.
  const saveHistory = () => {
    const bc = brushCanvasRef.current;
    if (!bc) return;
    const ctx = bc.getContext('2d');
    if (!ctx || bc.width === 0 || bc.height === 0) return;
    historyRef.current = [
      ...historyRef.current.slice(-(MAX_HISTORY - 1)),
      {
        brush: ctx.getImageData(0, 0, bc.width, bc.height),
        shapes: shapesRef.current.map((s) => ({ ...s })),
      },
    ];
  };

  // Fusiona las figuras vectoriales en la capa de trazos.
  // Así el borrador, el pincel y el relleno actúan sobre UNA sola capa:
  // se pueden borrar figuras enteras o a pedazos.
  const commitShapesToBrush = () => {
    const bc = brushCanvasRef.current;
    if (!bc || shapesRef.current.length === 0) return;
    const bctx = bc.getContext('2d');
    if (!bctx) return;
    saveHistory();
    for (const s of shapesRef.current) {
      drawShape(bctx, s);
    }
    shapesRef.current = [];
    selectedIdRef.current = null;
    setSelectedShapeId(null);
    paintCanvas();
    rerender();
  };

  const selectTool = (next: Tool) => {
    // Al pasar a pincel, borrador o relleno, las figuras se integran al dibujo.
    if (next === 'brush' || next === 'eraser' || next === 'fill') {
      commitShapesToBrush();
    }
    setTool(next);
  };

  // --- Resize canvas al tamaño disponible (100% = tamaño normal) ---
  const resizeCanvas = () => {
    const vp = viewportRef.current;
    const canvas = canvasRef.current;
    const img = bgImageRef.current;
    if (!vp || !canvas || !img || !img.naturalWidth) return;

    // Se mide el contenedor exterior para que las barras de scroll del zoom
    // no alteren el tamaño base del lienzo.
    const availW = Math.max(1, (vp.parentElement?.clientWidth || vp.clientWidth) - 32);
    const maxH = Math.max(1, Math.round(window.innerHeight * 0.6));
    const ratio = img.naturalWidth / img.naturalHeight;
    let w = availW;
    let h = Math.round(w / ratio);
    if (h > maxH) {
      h = maxH;
      w = Math.round(h * ratio);
    }
    if (w < 1 || h < 1) return;
    if (canvas.width === w && canvas.height === h) return;

    // Save brush contents
    let brushData: ImageData | null = null;
    if (brushCanvasRef.current) {
      const bc = brushCanvasRef.current;
      if (bc.width > 0 && bc.height > 0) {
        const bctx = bc.getContext('2d');
        if (bctx) brushData = bctx.getImageData(0, 0, bc.width, bc.height);
      }
    }

    canvas.width = w;
    canvas.height = h;

    initBrushCanvas(w, h);
    const bctx = brushCanvasRef.current!.getContext('2d');
    if (bctx && brushData) {
      bctx.putImageData(brushData, 0, 0);
    }

    setBaseSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    paintCanvas();
  };

  // --- Load image ---
  const loadImage = (src: string) => {
    setImage(src);
    const img = new window.Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      bgImageRef.current = img;
      requestAnimationFrame(() => resizeCanvas());
    };
    img.src = src;
  };

  useEffect(() => {
    if (initialImage && !image) loadImage(initialImage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialImage]);

  useEffect(() => {
    const ro = new ResizeObserver(() => resizeCanvas());
    if (viewportRef.current) ro.observe(viewportRef.current);
    window.addEventListener('resize', resizeCanvas);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', resizeCanvas);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Ctrl + rueda para ampliar/acercar sin cambiar de herramienta
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setZoom((z) => clampZoom(z + (e.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP)));
    };
    vp.addEventListener('wheel', onWheel, { passive: false });
    return () => vp.removeEventListener('wheel', onWheel);
  }, [image]);

  // Mantener el centro visible al ampliar
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp || zoom <= 1) return;
    vp.scrollLeft = (vp.scrollWidth - vp.clientWidth) / 2;
    vp.scrollTop = (vp.scrollHeight - vp.clientHeight) / 2;
  }, [zoom, image]);

  // --- Flood fill ---
  const floodFill = (startX: number, startY: number, fillColor: string) => {
    const brushCanvas = brushCanvasRef.current;
    if (!brushCanvas) return;
    const bctx = brushCanvas.getContext('2d');
    if (!bctx) return;

    const w = brushCanvas.width, h = brushCanvas.height;
    if (w === 0 || h === 0) return;

    // Composite brush + shapes (strokes only) onto offscreen canvas for boundary detection
    const offscreen = document.createElement('canvas');
    offscreen.width = w;
    offscreen.height = h;
    const offCtx = offscreen.getContext('2d');
    if (!offCtx) return;
    offCtx.drawImage(brushCanvas, 0, 0);
    for (const s of shapesRef.current) {
      drawShape(offCtx, s);
    }
    const compData = offCtx.getImageData(0, 0, w, h);
    const comp = compData.data;

    // Start pixel color (on the composite = brush + shapes)
    const sx = Math.floor(startX), sy = Math.floor(startY);
    if (sx < 0 || sx >= w || sy < 0 || sy >= h) return;
    const si = sy * w + sx;
    const sr = comp[si * 4], sg = comp[si * 4 + 1], sb = comp[si * 4 + 2], sa = comp[si * 4 + 3];

    // Parse fill color
    const fr = parseInt(fillColor.slice(1, 3), 16);
    const fg = parseInt(fillColor.slice(3, 5), 16);
    const fb = parseInt(fillColor.slice(5, 7), 16);

    const isTransparent = sa === 0;

    const visited = new Uint8Array(w * h);
    const stack: [number, number][] = [[sx, sy]];
    const tol = isTransparent ? 0 : 30;

    const match = (idx: number) => {
      if (isTransparent) {
        return comp[idx + 3] === 0;
      }
      return Math.abs(comp[idx] - sr) <= tol &&
             Math.abs(comp[idx + 1] - sg) <= tol &&
             Math.abs(comp[idx + 2] - sb) <= tol &&
             Math.abs(comp[idx + 3] - sa) <= tol;
    };

    while (stack.length) {
      const [x, y] = stack.pop()!;
      if (x < 0 || x >= w || y < 0 || y >= h) continue;
      const vi = y * w + x;
      if (visited[vi]) continue;
      const di = vi * 4;
      if (!match(di)) continue;
      visited[vi] = 1;
      comp[di] = fr; comp[di + 1] = fg; comp[di + 2] = fb; comp[di + 3] = 255;
      stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
    }

    // Write fill result to brush canvas
    const brushData = bctx.getImageData(0, 0, w, h);
    const bd = brushData.data;
    for (let i = 0; i < w * h; i++) {
      if (visited[i]) {
        bd[i * 4] = fr;
        bd[i * 4 + 1] = fg;
        bd[i * 4 + 2] = fb;
        bd[i * 4 + 3] = 255;
      }
    }
    bctx.putImageData(brushData, 0, 0);
    paintCanvas();
  };

  // Construye una figura a partir del punto inicial y el actual.
  // Las líneas conservan signo (pueden ir en cualquier dirección).
  const makeShape = (
    type: ShapeType,
    sx: number,
    sy: number,
    px: number,
    py: number,
    id: string,
    filled: boolean
  ): ShapeObject => {
    let x = Math.min(sx, px);
    let y = Math.min(sy, py);
    let w = Math.abs(px - sx);
    let h = Math.abs(py - sy);

    if (type === 'line') {
      x = sx; y = sy; w = px - sx; h = py - sy;
    } else if (type === 'circle') {
      const r = Math.max(w, h);
      x = sx - r;
      y = sy - r;
      w = r * 2;
      h = r * 2;
    }

    return {
      id,
      type,
      x, y, width: w, height: h,
      color,
      lineWidth: brushSize,
      fill: filled && type !== 'line' ? color : undefined,
    };
  };

  // --- Event handlers ---
  const handlePointerDown = (e: React.MouseEvent | React.TouchEvent) => {
    e.preventDefault();
    const vp = viewportRef.current;
    const middleButton = 'button' in e && e.button === 1;
    if (vp && (panMode || spacePressedRef.current || middleButton)) {
      isPanningRef.current = true;
      const pt = 'touches' in e ? e.touches[0] : e;
      panStartRef.current = {
        x: pt.clientX,
        y: pt.clientY,
        left: vp.scrollLeft,
        top: vp.scrollTop,
      };
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const pos = getPos(e);
    const bc = brushCanvasRef.current?.getContext('2d');

    if (tool === 'fill') {
      saveHistory();
      floodFill(pos.x, pos.y, color);
      return;
    }

    if (tool === 'brush' || tool === 'eraser') {
      saveHistory();
      isDrawingRef.current = true;
      if (bc) {
        bc.globalCompositeOperation = tool === 'eraser' ? 'destination-out' : 'source-over';
        bc.beginPath();
        bc.moveTo(pos.x, pos.y);
        bc.strokeStyle = color;
        bc.lineWidth = brushSize;
        bc.lineCap = 'round';
        bc.lineJoin = 'round';
      }
      return;
    }

    // Shape tools — check if clicking on a handle to resize
    if (selectedIdRef.current) {
      const sel = shapesRef.current.find(s => s.id === selectedIdRef.current);
      if (sel) {
        const handle = hitHandle(pos.x, pos.y, sel);
        if (handle) {
          saveHistory();
          isResizingRef.current = true;
          resizeHandleRef.current = handle;
          resizeOrigRef.current = { ...sel };
          resizeStartRef.current = pos;
          return;
        }
      }
    }

    // Check if clicking on a shape (for selection)
    for (let i = shapesRef.current.length - 1; i >= 0; i--) {
      const s = shapesRef.current[i];
      if (hitShape(pos.x, pos.y, s)) {
        selectedIdRef.current = s.id;
        setSelectedShapeId(s.id);
        paintCanvas();
        return;
      }
    }

    // Deselect
    selectedIdRef.current = null;
    setSelectedShapeId(null);

    // Start creating a new shape
    isCreatingRef.current = true;
    createStartRef.current = pos;
  };

  const handlePointerMove = (e: React.MouseEvent | React.TouchEvent) => {
    e.preventDefault();
    const vp = viewportRef.current;
    if (isPanningRef.current && vp) {
      const pt = 'touches' in e ? e.touches[0] : e;
      vp.scrollLeft = panStartRef.current.left - (pt.clientX - panStartRef.current.x);
      vp.scrollTop = panStartRef.current.top - (pt.clientY - panStartRef.current.y);
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const pos = getPos(e);
    const bc = brushCanvasRef.current?.getContext('2d');

    if ((tool === 'brush' || tool === 'eraser') && isDrawingRef.current && bc) {
      bc.lineTo(pos.x, pos.y);
      bc.stroke();
      // Render brush progress onto main canvas
      paintCanvas();
      return;
    }

    // Resize
    if (isResizingRef.current && resizeOrigRef.current) {
      const orig = resizeOrigRef.current;
      const dx = pos.x - resizeStartRef.current.x;
      const dy = pos.y - resizeStartRef.current.y;
      const h = resizeHandleRef.current;
      let nx = orig.x, ny = orig.y, nw = orig.width, nh = orig.height;

      if (orig.type === 'line') {
        if (h === 'start') { nx = orig.x + dx; ny = orig.y + dy; nw = orig.width - dx; nh = orig.height - dy; }
        else if (h === 'end') { nw = orig.width + dx; nh = orig.height + dy; }
      } else {
        if (h === 'tl') { nx = orig.x + dx; ny = orig.y + dy; nw = orig.width - dx; nh = orig.height - dy; }
        else if (h === 'tr') { ny = orig.y + dy; nw = orig.width + dx; nh = orig.height - dy; }
        else if (h === 'bl') { nx = orig.x + dx; nw = orig.width - dx; nh = orig.height + dy; }
        else if (h === 'br') { nw = orig.width + dx; nh = orig.height + dy; }

        // Normalize negative dimensions
        if (nw < 0) { nw = -nw; nx -= nw; }
        if (nh < 0) { nh = -nh; ny -= nh; }
      }

      const idx = shapesRef.current.findIndex(s => s.id === orig.id);
      if (idx !== -1) {
        shapesRef.current[idx] = { ...orig, x: nx, y: ny, width: nw, height: nh };
        paintCanvas();
      }
      return;
    }

    // Shape creation preview
    if (isCreatingRef.current) {
      const sx = createStartRef.current.x;
      const sy = createStartRef.current.y;
      const preview = makeShape(
        tool as ShapeType,
        sx, sy, pos.x, pos.y,
        '__preview__',
        fillEnabled
      );
      paintCanvas(preview);
      return;
    }

    // Hover cursor for handles
    if (selectedIdRef.current) {
      const sel = shapesRef.current.find(s => s.id === selectedIdRef.current);
      if (sel && hitHandle(pos.x, pos.y, sel)) {
        canvas.style.cursor = 'pointer';
        return;
      }
      canvas.style.cursor = 'crosshair';
    }
  };

  const handlePointerUp = (e: React.MouseEvent | React.TouchEvent) => {
    e.preventDefault();
    if (isPanningRef.current) {
      isPanningRef.current = false;
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;

    if (isDrawingRef.current) {
      isDrawingRef.current = false;
      const bc = brushCanvasRef.current?.getContext('2d');
      if (bc) bc.globalCompositeOperation = 'source-over';
      return;
    }

    if (isResizingRef.current) {
      isResizingRef.current = false;
      resizeOrigRef.current = null;
      // Sync state for undo
      rerender();
      return;
    }

    if (isCreatingRef.current) {
      isCreatingRef.current = false;
      const pos = getPos(e);
      const sx = createStartRef.current.x;
      const sy = createStartRef.current.y;
      const shape = makeShape(
        tool as ShapeType,
        sx, sy, pos.x, pos.y,
        genId(),
        fillEnabled
      );

      // Minimum size / length check
      const tooSmall = shape.type === 'line'
        ? Math.hypot(shape.width, shape.height) < 5
        : shape.width < 5 && shape.height < 5;
      if (tooSmall) {
        paintCanvas();
        return;
      }

      saveHistory();
      shapesRef.current = [...shapesRef.current, shape];
      paintCanvas();
      rerender();
    }
  };

  // --- Actions ---
  const undo = () => {
    const h = historyRef.current;
    if (h.length === 0) return;
    const prev = h.pop()!;
    const bc = brushCanvasRef.current?.getContext('2d');
    if (bc && brushCanvasRef.current) {
      bc.putImageData(prev.brush, 0, 0);
    }
    shapesRef.current = prev.shapes;
    if (selectedIdRef.current && !prev.shapes.some(s => s.id === selectedIdRef.current)) {
      selectedIdRef.current = null;
      setSelectedShapeId(null);
    }
    paintCanvas();
    rerender();
  };

  const clearCanvas = () => {
    saveHistory();
    shapesRef.current = [];
    selectedIdRef.current = null;
    setSelectedShapeId(null);
    const bc = brushCanvasRef.current?.getContext('2d');
    if (bc && brushCanvasRef.current) {
      bc.clearRect(0, 0, brushCanvasRef.current.width, brushCanvasRef.current.height);
    }
    paintCanvas();
    rerender();
  };

  const deleteSelected = () => {
    if (!selectedIdRef.current) return;
    saveHistory();
    shapesRef.current = shapesRef.current.filter(s => s.id !== selectedIdRef.current);
    selectedIdRef.current = null;
    setSelectedShapeId(null);
    paintCanvas();
    rerender();
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA');
      if (!typing && e.code === 'Space') {
        spacePressedRef.current = true;
        e.preventDefault();
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedIdRef.current) {
          e.preventDefault();
          deleteSelected();
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') spacePressedRef.current = false;
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSave = () => {
    if (!bgImageRef.current || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const offscreen = document.createElement('canvas');
    offscreen.width = canvas.width;
    offscreen.height = canvas.height;
    const offCtx = offscreen.getContext('2d');
    if (offCtx) {
      offCtx.drawImage(bgImageRef.current, 0, 0, offscreen.width, offscreen.height);
      if (brushCanvasRef.current) {
        offCtx.drawImage(brushCanvasRef.current, 0, 0);
      }
      for (const s of shapesRef.current) {
        drawShape(offCtx, s);
      }
    }
    onSave(image!, offscreen.toDataURL('image/png'));
  };

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (event) => loadImage(event.target?.result as string);
      reader.readAsDataURL(file);
    }
  };

  // --- Render ---
  const TOOLS: { id: Tool; icon: React.ReactNode }[] = [
    { id: 'brush', icon: <Pencil className="w-4 h-4 sm:w-5 sm:h-5" /> },
    { id: 'eraser', icon: <Eraser className="w-4 h-4 sm:w-5 sm:h-5" /> },
    { id: 'line', icon: <Minus className="w-4 h-4 sm:w-5 sm:h-5 -rotate-45" /> },
    { id: 'fill', icon: <Droplets className="w-4 h-4 sm:w-5 sm:h-5" /> },
    { id: 'circle', icon: <Circle className="w-4 h-4 sm:w-5 sm:h-5" /> },
    { id: 'rect', icon: <Square className="w-4 h-4 sm:w-5 sm:h-5" /> },
    { id: 'triangle', icon: <Triangle className="w-4 h-4 sm:w-5 sm:h-5" /> },
  ];

  return (
    <div className="w-full flex flex-col items-center gap-6">
      {!image ? (
        <div className="w-full max-w-2xl aspect-video rounded-2xl glass-panel flex flex-col items-center justify-center p-8 border-dashed border-2 border-dark-glass-border hover:border-brand-primary transition-colors">
          <Upload className="w-12 h-12 text-gray-400 mb-4" />
          <h3 className="text-xl font-bold text-white mb-2">{t('canvas.heading')}</h3>
          <p className="text-gray-400 text-center mb-6">{t('canvas.desc')}</p>
          <label className="bg-brand-primary hover:bg-brand-primary/90 text-white px-6 py-3 rounded-full font-semibold cursor-pointer transition-colors shadow-lg shadow-brand-primary/20">
            {t('canvas.upload')}
            <input type="file" className="hidden" accept="image/*" onChange={handleImageUpload} />
          </label>
        </div>
      ) : (
        <div className="w-full max-w-4xl flex flex-col gap-4">
          {/* Toolbar */}
          <div className="glass-panel p-3 sm:p-4 rounded-xl flex flex-wrap items-center justify-between gap-2 sm:gap-4">
            <div className="flex flex-wrap items-center gap-2 sm:gap-4">
              {/* Tool selector */}
              <div className="flex items-center gap-1 bg-black/30 rounded-xl p-1">
                {TOOLS.map((t) => (
                  <button
                    key={t.id}
                    onClick={() => selectTool(t.id)}
                    className={`p-1.5 sm:p-2 rounded-lg transition-colors ${
                      tool === t.id ? 'bg-brand-primary text-white' : 'text-gray-400 hover:text-white'
                    }`}
                  >
                    {t.icon}
                  </button>
                ))}
              </div>

              {(tool === 'circle' || tool === 'rect' || tool === 'triangle') && (
                <button
                  onClick={() => setFillEnabled(!fillEnabled)}
                  className={`p-1.5 sm:p-2 rounded-lg transition-colors ${
                    fillEnabled ? 'bg-brand-primary text-white' : 'bg-black/30 text-gray-400 hover:text-white'
                  }`}
                  title={t('canvas.tool.fill')}
                >
                  <PaintBucket className="w-4 h-4 sm:w-5 sm:h-5" />
                </button>
              )}

              <div className="flex items-center gap-1.5 sm:gap-2">
                <span className="text-[11px] sm:text-sm text-gray-300 hidden sm:inline">{t('canvas.tool.stroke')}</span>
                <input type="color" value={color} onChange={(e) => setColor(e.target.value)} className="w-7 h-7 sm:w-8 sm:h-8 rounded cursor-pointer bg-transparent border-0 p-0" />
              </div>

              <div className="w-full sm:w-auto flex flex-wrap justify-center gap-1 sm:gap-1.5">
                {PRESET_COLORS.map((c) => (
                  <button
                    key={c}
                    onClick={() => setColor(c)}
                    className={`w-5 h-5 sm:w-6 sm:h-6 rounded-full border-2 transition-all ${
                      color === c ? 'border-white scale-125' : 'border-transparent hover:scale-110'
                    }`}
                    style={{ backgroundColor: c }}
                    title={c}
                  />
                ))}
              </div>

              <div className="flex items-center gap-1.5 sm:gap-2">
                <span className="text-[11px] sm:text-sm text-gray-300 hidden sm:inline">{t('canvas.tool.size')}</span>
                <input type="range" min="1" max="20" value={brushSize} onChange={(e) => setBrushSize(parseInt(e.target.value))} className="w-16 sm:w-24 accent-brand-secondary" />
              </div>
            </div>

            <div className="flex items-center gap-1 sm:gap-2">
              {selectedShapeId && (
                <button onClick={deleteSelected} className="p-1.5 sm:p-2 text-red-400 hover:text-red-300 hover:bg-red-400/10 rounded-lg transition-colors" title="Delete shape">
                  <X className="w-4 h-4 sm:w-5 sm:h-5" />
                </button>
              )}
              <button onClick={undo} disabled={historyRef.current.length === 0} className="p-1.5 sm:p-2 text-gray-300 hover:text-white hover:bg-white/10 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed" title={t('canvas.undo')}>
                <Undo className="w-4 h-4 sm:w-5 sm:h-5" />
              </button>
              <button onClick={() => setImage(null)} className="p-1.5 sm:p-2 text-red-400 hover:text-red-300 hover:bg-red-400/10 rounded-lg transition-colors" title={t('canvas.change')}>
                <Trash2 className="w-4 h-4 sm:w-5 sm:h-5" />
              </button>
            </div>
          </div>

          {/* Zoom controls */}
          <div className="glass-panel px-3 sm:px-4 py-2 rounded-xl flex flex-wrap items-center justify-center gap-2 sm:gap-4">
            <div className="flex items-center gap-1">
              <button
                onClick={() => setZoom((z) => clampZoom(z - ZOOM_STEP))}
                disabled={zoom <= ZOOM_MIN}
                className="p-1.5 rounded-lg text-gray-300 hover:text-white hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed"
                title={t('canvas.zoomOut')}
              >
                <ZoomOut className="w-4 h-4 sm:w-5 sm:h-5" />
              </button>
              <span
                className={`min-w-[54px] text-center text-xs sm:text-sm font-bold tabular-nums px-2 py-0.5 rounded-md border ${
                  zoom > 1
                    ? 'bg-brand-primary/20 text-brand-accent border-brand-primary/40'
                    : zoom < 1
                    ? 'bg-sky-500/15 text-sky-300 border-sky-500/30'
                    : 'bg-white/5 text-gray-200 border-dark-glass-border'
                }`}
              >
                {Math.round(zoom * 100)}%
              </span>
              <button
                onClick={() => setZoom((z) => clampZoom(z + ZOOM_STEP))}
                disabled={zoom >= ZOOM_MAX}
                className="p-1.5 rounded-lg text-gray-300 hover:text-white hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed"
                title={t('canvas.zoomIn')}
              >
                <ZoomIn className="w-4 h-4 sm:w-5 sm:h-5" />
              </button>
            </div>

            <input
              type="range"
              min={ZOOM_MIN * 100}
              max={ZOOM_MAX * 100}
              step={ZOOM_STEP * 100}
              value={Math.round(zoom * 100)}
              onChange={(e) => setZoom(clampZoom(Number(e.target.value) / 100))}
              className="w-28 sm:w-48 accent-brand-secondary"
              aria-label={t('canvas.zoom')}
            />

            <button
              onClick={() => setZoom(1)}
              disabled={zoom === 1}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] sm:text-xs text-gray-300 hover:text-white hover:bg-white/10 border border-dark-glass-border disabled:opacity-40 disabled:cursor-not-allowed"
              title={t('canvas.zoomReset')}
            >
              <Maximize2 className="w-3.5 h-3.5" />
              <span>{t('canvas.zoomReset')}</span>
            </button>

            {zoom > 1 && (
              <>
                <span className="text-[10px] sm:text-xs text-brand-accent font-semibold">
                  {t('canvas.zoomed')}
                </span>
                <button
                  onClick={() => setPanMode((p) => !p)}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] sm:text-xs transition-colors ${
                    panMode
                      ? 'bg-brand-primary text-white'
                      : 'text-gray-300 hover:text-white hover:bg-white/10 border border-dark-glass-border'
                  }`}
                  title={t('canvas.pan')}
                >
                  <Hand className="w-3.5 h-3.5" />
                  <span>{t('canvas.pan')}</span>
                </button>
              </>
            )}
          </div>

          {/* Canvas area (con scroll al ampliar) */}
          <div className="w-full bg-black/20 rounded-2xl p-3 sm:p-4 border border-dark-glass-border">
            <div
              ref={viewportRef}
              className={`w-full max-h-[60vh] overflow-auto rounded-lg ${panMode ? 'cursor-grab' : ''}`}
            >
              <div
                style={{
                  width: (baseSize.w || 0) * zoom || undefined,
                  height: (baseSize.h || 0) * zoom || undefined,
                  position: 'relative',
                  margin: 'auto',
                  flexShrink: 0,
                }}
              >
                <div
                  ref={containerRef}
                  className="relative touch-none"
                  style={{
                    width: baseSize.w || undefined,
                    height: baseSize.h || undefined,
                    transform: `scale(${zoom})`,
                    transformOrigin: 'top left',
                  }}
                >
                  {/* invisible img to maintain aspect ratio and constraints */}
                  <img src={image} alt="" className="max-w-full max-h-[60vh] block rounded-lg opacity-0" />
                  <canvas
                    ref={canvasRef}
                    onMouseDown={handlePointerDown}
                    onMouseMove={handlePointerMove}
                    onMouseUp={handlePointerUp}
                    onMouseLeave={handlePointerUp}
                    onTouchStart={handlePointerDown}
                    onTouchMove={handlePointerMove}
                    onTouchEnd={handlePointerUp}
                    onTouchCancel={handlePointerUp}
                    className={`absolute inset-0 w-full h-full rounded-lg ${panMode ? 'cursor-grab' : 'cursor-crosshair'}`}
                    style={{ touchAction: 'none' }}
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="flex justify-end mt-4">
            <button onClick={handleSave} className="bg-brand-primary hover:bg-brand-primary/90 text-white px-8 py-3 rounded-full font-bold flex items-center gap-2 transition-colors shadow-lg shadow-brand-primary/20">
              <Save className="w-5 h-5" />
              {t('canvas.continue')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
