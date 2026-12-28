import React, { useState, useRef, useEffect, useCallback, type ChangeEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { itemName as displayName } from '../../utils/itemName';
import { ArrowLeft, Info, Images, Loader2, AlertCircle, CheckCircle, CheckCircle2, Zap, X, ChevronDown, Check, Star, Sparkles } from 'lucide-react';
import { awsNovaService, type DetectedClothingItem } from '../../services/awsNova';
import { type ClothingItem, ClothingCategory, Season } from '../../types';
import { useWardrobe } from '../../context/WardrobeContext';
import { compressImage, cropImageByRect, cropImageToBoundingBox, cropImageWithFocus } from '../../utils/imageUtils';
import { prodDiag } from '../../utils/productionDiagnostics';
import { MOODS } from '../../data/moods';
import { COLOR_PALETTE } from '../../data/colorPalette';
import type { ItemBoundingBox } from '../../types';
import { normalizeMoodIds } from '../../services/agents/agentOutputGuards';

interface CameraScannerOverlayProps {
    isOpen: boolean;
    onClose: () => void;
}

const ALL_SEASONS = Object.values(Season);
const OVERLAP_WARNING_THRESHOLD = 0.45;
/** What the user can change about a detected piece before it's saved. */
type SaveEdits = {
    name: string;
    seasons: string[];
    moods: string[];
    focus: FocusCalibration;
};

type FocusCalibration = {
    x: number;
    y: number;
    zoom: number;
    roi: { x: number; y: number; width: number; height: number };
};
type PixelRect = { x: number; y: number; width: number; height: number };
type DragState = {
    startX: number;
    startY: number;
    startFocusX: number;
    startFocusY: number;
};
type RoiHandle = 'n' | 'e' | 's' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
type RoiDragState = {
    mode: 'move' | 'resize';
    handle?: RoiHandle;
    startX: number;
    startY: number;
    startRoi: { x: number; y: number; width: number; height: number };
};

const getOverlapRatio = (a?: ItemBoundingBox, b?: ItemBoundingBox): number => {
    if (!a || !b) return 0;
    const aRight = a.x + a.width;
    const aBottom = a.y + a.height;
    const bRight = b.x + b.width;
    const bBottom = b.y + b.height;

    const intersectionWidth = Math.max(0, Math.min(aRight, bRight) - Math.max(a.x, b.x));
    const intersectionHeight = Math.max(0, Math.min(aBottom, bBottom) - Math.max(a.y, b.y));
    const intersectionArea = intersectionWidth * intersectionHeight;
    if (intersectionArea <= 0) return 0;

    const minArea = Math.min(a.width * a.height, b.width * b.height);
    if (minArea <= 0) return 0;
    return intersectionArea / minArea;
};

export const CameraScannerOverlay: React.FC<CameraScannerOverlayProps> = ({ isOpen, onClose }) => {
    const { addClothingItem, addTryItItem } = useWardrobe();
    // Low-friction review: the AI fills everything in; seasons and moods stay folded away.
    const [showDetails, setShowDetails] = useState(false);
    const [wearMore, setWearMore] = useState(false);
    const [isSaving, setIsSaving] = useState(false);
    const [doneSummary, setDoneSummary] = useState<Array<{ id: string; name: string }> | null>(null);
    const savedRef = useRef<Array<{ id: string; name: string }>>([]);
    const navigate = useNavigate();

    const [selectedImage, setSelectedImage] = useState<string | null>(null);
    const [isAnalyzing, setIsAnalyzing] = useState(false);

    // Multi-item state
    const [detectedItems, setDetectedItems] = useState<DetectedClothingItem[]>([]);
    const [currentItemIndex, setCurrentItemIndex] = useState(0);

    // Per-item editable fields
    const [itemName, setItemName] = useState('');
    const [selectedSeasons, setSelectedSeasons] = useState<string[]>([]);
    const [selectedMoods, setSelectedMoods] = useState<string[]>([]);
    const [colorSheetOpen, setColorSheetOpen] = useState(false);
    const [focusCalibrations, setFocusCalibrations] = useState<Record<number, FocusCalibration>>({});
    const [isDraggingFocus, setIsDraggingFocus] = useState(false);
    const [isCropEditorOpen, setIsCropEditorOpen] = useState(false);
    const [originalImageAspect, setOriginalImageAspect] = useState(1);
    const [cropPreviewImage, setCropPreviewImage] = useState<string | null>(null);
    const [confirmedCropItems, setConfirmedCropItems] = useState<Record<number, boolean>>({});
    const dragStateRef = useRef<DragState | null>(null);
    const roiDragStateRef = useRef<RoiDragState | null>(null);
    const dragCleanupRef = useRef<(() => void) | null>(null);
    const cropSnapshotRef = useRef<FocusCalibration | null>(null);
    const currentFocusRef = useRef<FocusCalibration>({ x: 50, y: 50, zoom: 1.1, roi: { x: 15, y: 15, width: 70, height: 70 } });
    const currentItemIndexRef = useRef<number>(0);
    const focusViewportRef = useRef<HTMLDivElement>(null);

    const fileInputRef = useRef<HTMLInputElement>(null);
    const videoRef = useRef<HTMLVideoElement>(null);
    const streamRef = useRef<MediaStream | null>(null);
    const [showInfo, setShowInfo] = useState(false);
    const [cameraError, setCameraError] = useState<string | null>(null);
    /** The flash is the camera's torch; only some phones and browsers let a web page switch it. */
    const [torchSupported, setTorchSupported] = useState(false);
    const [torchOn, setTorchOn] = useState(false);
    /** The AI couldn't read the photo: the user names the piece or retakes it. */
    const [unreadable, setUnreadable] = useState(false);
    const safeAreaTop = 'env(safe-area-inset-top, 0px)';
    const safeAreaBottom = 'env(safe-area-inset-bottom, 0px)';

    const currentItem = detectedItems[currentItemIndex] ?? null;
    const totalItems = detectedItems.length;
    const isLastItem = currentItemIndex >= totalItems - 1;
    const currentItemOverlap = currentItem
        ? detectedItems.reduce((maxRatio, item, idx) => {
            if (idx === currentItemIndex) return maxRatio;
            return Math.max(maxRatio, getOverlapRatio(currentItem.detectionBox, item.detectionBox));
        }, 0)
        : 0;
    const hasHeavyOverlap = currentItemOverlap >= OVERLAP_WARNING_THRESHOLD;
    const overlapFor = (index: number) => {
        const target = detectedItems[index];
        if (!target) return 0;
        return detectedItems.reduce((maxRatio, item, idx) => (
            idx === index ? maxRatio : Math.max(maxRatio, getOverlapRatio(target.detectionBox, item.detectionBox))
        ), 0);
    };
    const cropViewportWidth = 1000;
    const cropViewportHeight = Math.max(1, Math.round(cropViewportWidth / originalImageAspect));
    const squarePixelRoiToPercent = (centerXPercent: number, centerYPercent: number, sizePixel: number): FocusCalibration['roi'] => {
        const size = Math.min(cropViewportWidth, cropViewportHeight, Math.max(120, sizePixel));
        const widthPercent = (size / cropViewportWidth) * 100;
        const heightPercent = (size / cropViewportHeight) * 100;
        return {
            x: Math.min(100 - widthPercent, Math.max(0, centerXPercent - widthPercent / 2)),
            y: Math.min(100 - heightPercent, Math.max(0, centerYPercent - heightPercent / 2)),
            width: widthPercent,
            height: heightPercent,
        };
    };

    const getDefaultRoiForItem = (item: DetectedClothingItem): FocusCalibration['roi'] => {
        if (!item.detectionBox) {
            return squarePixelRoiToPercent(50, 50, Math.min(cropViewportWidth, cropViewportHeight) * 0.7);
        }

        const centerX = (item.detectionBox.x + item.detectionBox.width / 2) * 100;
        const centerY = (item.detectionBox.y + item.detectionBox.height / 2) * 100;
        const itemWidthPixels = item.detectionBox.width * cropViewportWidth;
        const itemHeightPixels = item.detectionBox.height * cropViewportHeight;
        const sizePixels = Math.max(itemWidthPixels, itemHeightPixels) * 1.18;
        return squarePixelRoiToPercent(centerX, centerY, sizePixels);
    };

    const defaultFocusForItem = (item: DetectedClothingItem): FocusCalibration => {
        return {
            x: 50,
            y: 50,
            zoom: 1,
            roi: getDefaultRoiForItem(item),
        };
    };
    const currentFocus = currentItem
        ? (focusCalibrations[currentItemIndex] ?? defaultFocusForItem(currentItem))
        : { x: 50, y: 50, zoom: 1.1, roi: { x: 15, y: 15, width: 70, height: 70 } };
    const getPixelRoi = (focus: FocusCalibration): PixelRect => ({
        x: (focus.roi.x / 100) * cropViewportWidth,
        y: (focus.roi.y / 100) * cropViewportHeight,
        width: (focus.roi.width / 100) * cropViewportWidth,
        height: (focus.roi.height / 100) * cropViewportHeight,
    });

    useEffect(() => {
        currentFocusRef.current = currentFocus;
        currentItemIndexRef.current = currentItemIndex;
    }, [currentFocus, currentItemIndex]);

    useEffect(() => {
        if (!selectedImage) return;
        let cancelled = false;
        const renderPreview = async () => {
            const focusedCrop = await cropImageWithFocus(
                selectedImage,
                currentFocus.x,
                currentFocus.y,
                currentFocus.zoom,
                {
                    targetWidth: cropViewportWidth,
                    targetHeight: cropViewportHeight,
                    quality: 0.82,
                }
            );
            const roiCrop = await cropImageByRect(focusedCrop, getPixelRoi(currentFocus), {
                quality: 0.86,
                coordinateSpace: "pixel",
            });
            if (!cancelled) {
                setCropPreviewImage(roiCrop);
            }
        };
        renderPreview();
        return () => {
            cancelled = true;
        };
    }, [selectedImage, currentFocus.x, currentFocus.y, currentFocus.zoom, currentFocus.roi, cropViewportHeight]);

    const endFocusDrag = useCallback(() => {
        dragStateRef.current = null;
        roiDragStateRef.current = null;
        setIsDraggingFocus(false);
        if (dragCleanupRef.current) {
            dragCleanupRef.current();
            dragCleanupRef.current = null;
        }
    }, []);

    const startFocusDrag = (clientX: number, clientY: number) => {
        if (dragCleanupRef.current) {
            dragCleanupRef.current();
            dragCleanupRef.current = null;
        }
        const next: DragState = {
            startX: clientX,
            startY: clientY,
            startFocusX: currentFocus.x,
            startFocusY: currentFocus.y,
        };
        dragStateRef.current = next;
        setIsDraggingFocus(true);

        const onMouseMove = (event: MouseEvent) => {
            event.preventDefault();
            moveFocusDrag(event.clientX, event.clientY);
        };
        const onMouseUp = () => endFocusDrag();
        const onTouchMove = (event: TouchEvent) => {
            const touch = event.touches[0];
            if (!touch) return;
            event.preventDefault();
            moveFocusDrag(touch.clientX, touch.clientY);
        };
        const onTouchEnd = () => endFocusDrag();

        window.addEventListener('mousemove', onMouseMove);
        window.addEventListener('mouseup', onMouseUp);
        window.addEventListener('touchmove', onTouchMove, { passive: false });
        window.addEventListener('touchend', onTouchEnd);
        window.addEventListener('touchcancel', onTouchEnd);

        dragCleanupRef.current = () => {
            window.removeEventListener('mousemove', onMouseMove);
            window.removeEventListener('mouseup', onMouseUp);
            window.removeEventListener('touchmove', onTouchMove);
            window.removeEventListener('touchend', onTouchEnd);
            window.removeEventListener('touchcancel', onTouchEnd);
        };
    };

    const moveFocusDrag = (clientX: number, clientY: number) => {
        const activeDrag = dragStateRef.current;
        if (!activeDrag || !focusViewportRef.current) return;
        const rect = focusViewportRef.current.getBoundingClientRect();
        if (!rect.width || !rect.height) return;

        const dx = clientX - activeDrag.startX;
        const dy = clientY - activeDrag.startY;
        const sensitivity = 100 / currentFocusRef.current.zoom;

        const nextX = Math.min(95, Math.max(5, activeDrag.startFocusX - (dx / rect.width) * sensitivity));
        const nextY = Math.min(95, Math.max(5, activeDrag.startFocusY - (dy / rect.height) * sensitivity));
        const activeIndex = currentItemIndexRef.current;

        setFocusCalibrations(prev => ({
            ...prev,
            [activeIndex]: { ...(prev[activeIndex] ?? currentFocusRef.current), x: nextX, y: nextY },
        }));
    };

    const startRoiDrag = (
        mode: 'move' | 'resize',
        clientX: number,
        clientY: number,
        handle?: RoiHandle
    ) => {
        if (dragCleanupRef.current) {
            dragCleanupRef.current();
            dragCleanupRef.current = null;
        }
        roiDragStateRef.current = {
            mode,
            handle,
            startX: clientX,
            startY: clientY,
            startRoi: currentFocus.roi,
        };
        setIsDraggingFocus(true);

        const onMouseMove = (event: MouseEvent) => {
            event.preventDefault();
            moveRoiDrag(event.clientX, event.clientY);
        };
        const onMouseUp = () => endFocusDrag();
        const onTouchMove = (event: TouchEvent) => {
            const touch = event.touches[0];
            if (!touch) return;
            event.preventDefault();
            moveRoiDrag(touch.clientX, touch.clientY);
        };
        const onTouchEnd = () => endFocusDrag();

        window.addEventListener('mousemove', onMouseMove);
        window.addEventListener('mouseup', onMouseUp);
        window.addEventListener('touchmove', onTouchMove, { passive: false });
        window.addEventListener('touchend', onTouchEnd);
        window.addEventListener('touchcancel', onTouchEnd);

        dragCleanupRef.current = () => {
            window.removeEventListener('mousemove', onMouseMove);
            window.removeEventListener('mouseup', onMouseUp);
            window.removeEventListener('touchmove', onTouchMove);
            window.removeEventListener('touchend', onTouchEnd);
            window.removeEventListener('touchcancel', onTouchEnd);
        };
    };

    const moveRoiDrag = (clientX: number, clientY: number) => {
        const active = roiDragStateRef.current;
        if (!active || !focusViewportRef.current) return;
        const rect = focusViewportRef.current.getBoundingClientRect();
        if (!rect.width || !rect.height) return;

        const dxPx = ((clientX - active.startX) / rect.width) * cropViewportWidth;
        const dyPx = ((clientY - active.startY) / rect.height) * cropViewportHeight;
        const minSizePx = 120;
        const startPixelRoi = {
            x: (active.startRoi.x / 100) * cropViewportWidth,
            y: (active.startRoi.y / 100) * cropViewportHeight,
            width: (active.startRoi.width / 100) * cropViewportWidth,
            height: (active.startRoi.height / 100) * cropViewportHeight,
        };
        const nextPixelRoi = { ...startPixelRoi };

        const next = { ...active.startRoi };
        if (active.mode === 'move') {
            nextPixelRoi.x = Math.min(cropViewportWidth - nextPixelRoi.width, Math.max(0, startPixelRoi.x + dxPx));
            nextPixelRoi.y = Math.min(cropViewportHeight - nextPixelRoi.height, Math.max(0, startPixelRoi.y + dyPx));
        } else {
            const h = active.handle;
            if (!h) return;
            const horizontalDelta = h.includes('w') ? -dxPx : dxPx;
            const verticalDelta = h.includes('n') ? -dyPx : dyPx;
            const sizeDelta = Math.abs(horizontalDelta) > Math.abs(verticalDelta) ? horizontalDelta : verticalDelta;
            const maxSizeX = h.includes('w')
                ? startPixelRoi.x + startPixelRoi.width
                : cropViewportWidth - startPixelRoi.x;
            const maxSizeY = h.includes('n')
                ? startPixelRoi.y + startPixelRoi.height
                : cropViewportHeight - startPixelRoi.y;
            const nextSize = Math.max(minSizePx, Math.min(maxSizeX, maxSizeY, startPixelRoi.width + sizeDelta));

            nextPixelRoi.width = nextSize;
            nextPixelRoi.height = nextSize;
            if (h.includes('w')) {
                nextPixelRoi.x = startPixelRoi.x + startPixelRoi.width - nextSize;
            }
            if (h.includes('n')) {
                nextPixelRoi.y = startPixelRoi.y + startPixelRoi.height - nextSize;
            }
        }

        next.x = (nextPixelRoi.x / cropViewportWidth) * 100;
        next.y = (nextPixelRoi.y / cropViewportHeight) * 100;
        next.width = (nextPixelRoi.width / cropViewportWidth) * 100;
        next.height = (nextPixelRoi.height / cropViewportHeight) * 100;

        const activeIndex = currentItemIndexRef.current;
        setFocusCalibrations(prev => ({
            ...prev,
            [activeIndex]: { ...(prev[activeIndex] ?? currentFocusRef.current), roi: next },
        }));
    };


    // Pre-fill editable fields from a detected item
    const prefillFromItem = (item: DetectedClothingItem, fromIntakeFallback?: boolean) => {
        if (fromIntakeFallback) {
            setItemName('');
            setSelectedSeasons([]);
            setSelectedMoods([]);
        } else {
            setItemName(item.subcategory);
            setSelectedSeasons(item.season as string[]);
            setSelectedMoods(normalizeMoodIds(item.userMoods, item.aiTags));
        }
    };

    // Initialize camera when opened
    useEffect(() => {
        if (isOpen && !selectedImage && !isAnalyzing) {
            startCamera();
        } else {
            stopCamera();
        }
        return () => stopCamera();
    }, [isOpen, selectedImage, isAnalyzing]);

    useEffect(() => {
        if (!currentItem) return;
        setFocusCalibrations(prev => {
            if (prev[currentItemIndex]) return prev;
            return { ...prev, [currentItemIndex]: defaultFocusForItem(currentItem) };
        });
    }, [currentItem, currentItemIndex, totalItems]);

    useEffect(() => () => endFocusDrag(), [endFocusDrag]);

    const startCamera = async () => {
        setCameraError(null);
        prodDiag.cameraStart();
        if (!navigator.mediaDevices?.getUserMedia) {
            prodDiag.cameraError(new Error('Camera not supported in this browser'));
            setCameraError('This browser can’t use the camera. Try the gallery instead.');
            return;
        }
        const originOk = location.protocol === 'https:' || location.hostname === 'localhost';
        prodDiag.cameraOriginCheck(originOk);
        if (!originOk) {
            prodDiag.cameraError(new Error('Camera requires HTTPS or localhost'));
            setCameraError('The camera needs a secure (https) connection.');
            return;
        }
        try {
            let mediaStream: MediaStream;
            try {
                mediaStream = await navigator.mediaDevices.getUserMedia({
                    video: { facingMode: 'environment' }
                });
            } catch {
                mediaStream = await navigator.mediaDevices.getUserMedia({ video: true });
            }
            streamRef.current = mediaStream;
            if (videoRef.current) {
                videoRef.current.srcObject = mediaStream;
            }
        } catch (err) {
            prodDiag.cameraError(err);
            const errMsg = (err as Error)?.message ?? String(err);
            console.error("Camera access denied or unavailable:", err);
            if (errMsg.includes('Permission') || errMsg.includes('denied') || (err as Error)?.name === 'NotAllowedError') {
                setCameraError('Camera access is off. Turn it on in your browser settings.');
            } else if (errMsg.includes('NotFound') || (err as Error)?.name === 'NotFoundError') {
                setCameraError('No camera found. Pick a photo from your gallery instead.');
            } else {
                setCameraError('The camera is taking a break. Use the gallery button instead.');
            }
        }
    };

    const stopCamera = useCallback(() => {
        const s = streamRef.current;
        if (s) {
            s.getTracks().forEach(track => track.stop());
            streamRef.current = null;
        }
        // Stopping the camera also turns the light off.
        setTorchSupported(false);
        setTorchOn(false);
    }, []);

    // Read once the video is playing: some phones don't report the torch before then.
    const detectTorch = () => {
        const track = streamRef.current?.getVideoTracks()[0];
        const capabilities = track?.getCapabilities?.() as { torch?: boolean } | undefined;
        setTorchSupported(Boolean(capabilities?.torch));
    };

    const toggleTorch = async () => {
        const track = streamRef.current?.getVideoTracks()[0];
        if (!track) return;
        try {
            await track.applyConstraints({ advanced: [{ torch: !torchOn } as MediaTrackConstraintSet] });
            setTorchOn(!torchOn);
        } catch (err) {
            console.warn('Could not switch the flash:', err);
            setTorchSupported(false);
            setTorchOn(false);
        }
    };

    if (!isOpen) return null;

    const handleFileSelect = async (e: ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(e.target.files ?? []);
        e.target.value = ''; // allow picking the same photo again
        if (files.length > 1) {
            // Several photos: hand them to the bulk reader, which lists every piece for one quick review.
            handleClose();
            window.dispatchEvent(new CustomEvent('open-bulk-upload', { detail: { files } }));
            return;
        }
        if (files[0]) {
            const file = files[0];
            const reader = new FileReader();
            reader.onloadend = async () => {
                stopCamera();
                const base64String = await compressImage(reader.result as string, 1024, 0.85, 1024);
                setSelectedImage(base64String);
                await analyzeImage(base64String);
            };
            reader.readAsDataURL(file);
        }
    };

    const capturePhoto = async () => {
        if (videoRef.current && streamRef.current) {
            const canvas = document.createElement('canvas');
            canvas.width = videoRef.current.videoWidth;
            canvas.height = videoRef.current.videoHeight;
            const ctx = canvas.getContext('2d');
            if (ctx) {
                ctx.drawImage(videoRef.current, 0, 0);
                const frame = canvas.toDataURL('image/jpeg', 0.8);
                stopCamera();
                const base64 = await compressImage(frame, 1024, 0.85, 1024);
                setSelectedImage(base64);
                await analyzeImage(base64);
            }
        }
    };

    const analyzeImage = async (base64: string) => {
        setIsAnalyzing(true);
        prodDiag.scannerAnalyzeStart();
        try {
            const result = await awsNovaService.analyzeClothingImage(base64);
            if (result.success) {
                const previewItems = await Promise.all(
                    result.items.map(async (item) => {
                        const previewCrop = await cropImageToBoundingBox(
                            base64,
                            item.detectionBox,
                            item.detectionConfidence,
                            {
                                paddingRatio: 0.05,
                                zoomInFactor: 1.35,
                            }
                        );
                        return {
                            ...item,
                            imageUrl: previewCrop.image,
                            thumbnailUrl: previewCrop.image,
                            sourceImageUrl: base64,
                        };
                    })
                );
                prodDiag.scannerAnalyzeEnd(true);
                setDetectedItems(previewItems);
                setCurrentItemIndex(0);
                const seededFocus: Record<number, FocusCalibration> = {};
                previewItems.forEach((_, index) => {
                    seededFocus[index] = defaultFocusForItem(previewItems[index]);
                });
                setFocusCalibrations(seededFocus);
                setUnreadable(result.usedFallback === true);
                prefillFromItem(previewItems[0], result.usedFallback === true);
            } else {
                prodDiag.scannerAnalyzeEnd(false);
                alert(result.message);
                setSelectedImage(null);
                startCamera();
            }
        } catch (error) {
            prodDiag.scannerAnalyzeError(error);
            console.error("[Scanner] Analysis failed:", error);
            alert("Hmm, that photo was hard to read. Try another shot?");
            setSelectedImage(null);
            startCamera();
        } finally {
            setIsAnalyzing(false);
        }
    };

    const toggleSeason = (season: string) => {
        setSelectedSeasons(prev =>
            prev.includes(season) ? prev.filter(s => s !== season) : [...prev, season]
        );
    };

    const toggleMood = (moodId: string) => {
        setSelectedMoods(prev =>
            prev.includes(moodId) ? prev.filter(m => m !== moodId) : [...prev, moodId]
        );
    };

    /** Save one detected piece with the given edits (the AI's values when untouched). Resolves to the new id. */
    const saveDetected = async (index: number, edits: SaveEdits): Promise<string | undefined> => {
        const item = detectedItems[index];
        if (!item || !selectedImage) return undefined;
        const heavyOverlap = overlapFor(index) >= OVERLAP_WARNING_THRESHOLD;
        prodDiag.scannerSaveStart();
        try {
            const calibrationBaseImage = selectedImage;
            const bboxCrop = await cropImageToBoundingBox(
                selectedImage,
                item.detectionBox,
                item.detectionConfidence,
                {
                    paddingRatio: 0.04,
                    zoomInFactor: 1.55,
                }
            );
            const focusedCrop = await cropImageWithFocus(
                calibrationBaseImage,
                edits.focus.x,
                edits.focus.y,
                edits.focus.zoom,
                { targetWidth: cropViewportWidth, targetHeight: cropViewportHeight, quality: 0.88 }
            );
            const roiCropped = await cropImageByRect(focusedCrop, getPixelRoi(edits.focus), {
                quality: 0.9,
                coordinateSpace: "pixel",
            });
            const primaryImage = await compressImage(
                roiCropped,
                640,
                0.85
            );

            const warnings: string[] = [];
            if (bboxCrop.usedFallback) {
                warnings.push('Try a retake: this piece blends into the background.');
            }
            if (heavyOverlap) {
                warnings.push('Try a retake: this piece overlaps another one.');
            }
            const mergedNotes = [item.userNotes, ...warnings].filter(Boolean).join(' ').trim();
            const moodIds = edits.moods.length > 0
                ? edits.moods
                : normalizeMoodIds(item.userMoods, item.aiTags);

            const itemToSave: Omit<ClothingItem, 'id' | 'dateAdded'> = {
                imageUrl: primaryImage,
                category: item.category || ClothingCategory.Tops,
                subcategory: edits.name || item.subcategory || "Unknown",
                color: item.color || "Unknown",
                colorHex: item.colorHex || "#000000",
                aiColor: item.aiColor,
                colorSource: item.colorSource,
                // Default to Spring when no seasons are selected — matches the
                // fallback in agentOutputGuards.ts:164. Empty arrays silently fail
                // the season.includes(currentSeason) filters in BehavioralAgent and
                // would exclude the item from insights and least-worn computation.
                season: edits.seasons.length > 0 ? (edits.seasons as Season[]) : [Season.Spring],
                wearFrequency: 0,
                lastWorn: null,
                aiTags: normalizeMoodIds(item.aiTags, moodIds),
                userMoods: moodIds,
                userNotes: mergedNotes || "",
                detectionBox: item.detectionBox,
                detectionConfidence: item.detectionConfidence,
                thumbnailUrl: primaryImage,
                thumbnailVersion: 2,
                scanItemCount: totalItems,
                focusPoint: { x: edits.focus.x, y: edits.focus.y },
                focusZoom: edits.focus.zoom,
                focusRoi: edits.focus.roi,
            };
            const id = await addClothingItem(itemToSave);
            prodDiag.scannerSaveEnd(true);
            return id;
        } catch (error) {
            prodDiag.scannerSaveError(error);
            console.error("[Scanner] Save failed:", error);
            return undefined;
        }
    };


    const currentEdits = (): SaveEdits => ({ name: itemName, seasons: selectedSeasons, moods: selectedMoods, focus: currentFocus });
    /** The AI's values for a piece the user didn't open (used by "Add all"). */
    const aiEdits = (index: number): SaveEdits => {
        const item = detectedItems[index];
        return {
            name: item.subcategory,
            seasons: item.season as string[],
            moods: normalizeMoodIds(item.userMoods, item.aiTags),
            focus: focusCalibrations[index] ?? defaultFocusForItem(item),
        };
    };

    const recordSaved = async (id: string | undefined, index: number, name: string, tagWearMore: boolean) => {
        if (!id) return;
        savedRef.current = [...savedRef.current, { id, name: displayName({ color: detectedItems[index].color, subcategory: name }) }];
        if (tagWearMore) await addTryItItem(id);
    };

    const finishScan = () => {
        const saved = savedRef.current;
        stopCamera();
        if (saved.length === 0) {
            alert("Couldn’t save that piece. Try again?");
            return;
        }
        setDoneSummary(saved);
    };

    const handleSaveAndContinue = async () => {
        setIsSaving(true);
        const name = itemName || currentItem?.subcategory || '';
        const id = await saveDetected(currentItemIndex, currentEdits());
        await recordSaved(id, currentItemIndex, name, wearMore);
        setIsSaving(false);
        if (!id) {
            alert("Couldn’t save that piece. Try again?");
            return;
        }
        if (isLastItem) finishScan();
        else advanceToNextItem();
    };

    /** Save this piece with the edits on screen and every remaining one as the AI filled it in. */
    const handleAddAll = async () => {
        setIsSaving(true);
        const name = itemName || currentItem?.subcategory || '';
        await recordSaved(await saveDetected(currentItemIndex, currentEdits()), currentItemIndex, name, wearMore);
        for (let i = currentItemIndex + 1; i < totalItems; i++) {
            const edits = aiEdits(i);
            await recordSaved(await saveDetected(i, edits), i, edits.name, false);
        }
        setIsSaving(false);
        finishScan();
    };

    const handleSkip = () => {
        if (!isLastItem) advanceToNextItem();
        else if (savedRef.current.length > 0) finishScan();
        else handleClose();
    };

    const advanceToNextItem = () => {
        const nextIndex = currentItemIndex + 1;
        setCurrentItemIndex(nextIndex);
        prefillFromItem(detectedItems[nextIndex]);
        setWearMore(false);
        setShowDetails(false);
    };

    const handleReset = () => {
        setSelectedImage(null);
        setDetectedItems([]);
        setUnreadable(false);
        setCurrentItemIndex(0);
        setItemName('');
        setSelectedSeasons([]);
        setSelectedMoods([]);
        setFocusCalibrations({});
        setIsCropEditorOpen(false);
        setCropPreviewImage(null);
        setConfirmedCropItems({});
        setIsAnalyzing(false);
        setCameraError(null);
        setWearMore(false);
        setShowDetails(false);
        startCamera();
    };

    const openCropEditor = () => {
        if (!currentItem) return;
        cropSnapshotRef.current = focusCalibrations[currentItemIndex] ?? defaultFocusForItem(currentItem);
        setIsCropEditorOpen(true);
    };

    const confirmCropEditor = () => {
        cropSnapshotRef.current = null;
        setConfirmedCropItems(prev => ({ ...prev, [currentItemIndex]: true }));
        setIsCropEditorOpen(false);
    };

    const cancelCropEditor = () => {
        if (cropSnapshotRef.current) {
            setFocusCalibrations(prev => ({
                ...prev,
                [currentItemIndex]: cropSnapshotRef.current as FocusCalibration,
            }));
        }
        cropSnapshotRef.current = null;
        setIsCropEditorOpen(false);
    };

    const handleClose = () => {
        stopCamera();
        handleReset();
        stopCamera(); // handleReset restarts the camera; the scanner is closing
        savedRef.current = [];
        setDoneSummary(null);
        onClose();
    };

    /** After saving: build a look around the first new piece right away (the first-minute payoff). */
    const styleNewPiece = () => {
        const first = doneSummary?.[0];
        handleClose();
        if (first) navigate('/', { state: { lockItemId: first.id } });
    };
    const seeCloset = () => {
        handleClose();
        navigate('/wardrobe');
    };

    return (
        <div className="absolute inset-0 z-[100] flex flex-col bg-black overflow-hidden">
            {/* Background — camera or selected image */}
            <div className="absolute inset-0 z-0 bg-black">
                {selectedImage ? (
                    <img
                        src={selectedImage}
                        alt="Captured"
                        className="w-full h-full object-cover"
                        onLoad={(e) => {
                            const img = e.currentTarget;
                            if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                                setOriginalImageAspect(img.naturalWidth / img.naturalHeight);
                            }
                        }}
                    />
                ) : (
                    <>
                        <video
                            ref={videoRef}
                            onPlaying={detectTorch}
                            autoPlay
                            playsInline
                            muted
                            className="w-full h-full object-cover"
                        />
                        {cameraError && (
                            <div className="absolute inset-0 flex flex-col items-center justify-center p-6 bg-black/80 text-center">
                                <p className="text-white font-medium mb-2">{cameraError}</p>
                                <p className="text-white/70 text-sm mb-4">Or give the camera another go.</p>
                                <button
                                    onClick={() => { setCameraError(null); startCamera(); }}
                                    className="px-5 py-2.5 bg-lime text-ink rounded-full text-sm font-bold"
                                >
                                    Try again
                                </button>
                            </div>
                        )}
                    </>
                )}
            </div>

            {/* Top Bar */}
            <div
                className="relative z-50 flex items-center justify-between bg-paper/95 backdrop-blur-md px-4 pb-3 border-b-[1.5px] border-ink"
                style={{ paddingTop: `calc(${safeAreaTop} + 8px)` }}
            >
                <button
                    onClick={handleClose}
                    aria-label="Close scanner"
                    className="flex items-center justify-center w-10 h-10 text-ink hover:bg-ink/5 rounded-full transition-colors"
                >
                    <ArrowLeft className="w-6 h-6" />
                </button>
                <h2 className="font-display text-ink text-xl font-extrabold tracking-tight text-center px-2">Scan your closet</h2>
                <button
                    onClick={() => setShowInfo(true)}
                    aria-label="How scanning works"
                    className="flex items-center justify-center w-10 h-10 text-ink hover:bg-ink/5 rounded-full transition-colors"
                >
                    <Info className="w-5 h-5" />
                </button>
            </div>

            {/* Info Modal */}
            {showInfo && (
                <div className="absolute inset-0 z-[110] flex items-center justify-center p-6 bg-black/60 backdrop-blur-sm animate-fade-in">
                    <div className="w-full max-w-sm bg-paper rounded-[28px] border-[1.5px] border-ink shadow-xl overflow-hidden animate-scale-in">
                        <div className="flex items-center justify-between p-5 border-b border-ink/10">
                            <div className="flex items-center gap-2">
                                <Info className="w-5 h-5 text-ink" />
                                <h3 className="font-display text-xl font-extrabold text-ink">How it works</h3>
                            </div>
                            <button
                                onClick={() => setShowInfo(false)}
                                aria-label="Close" className="w-10 h-10 flex items-center justify-center text-ink/50 hover:text-ink hover:bg-ink/5 rounded-full transition-colors"
                            >
                                <X className="w-5 h-5" />
                            </button>
                        </div>
                        <div className="p-6 space-y-4 text-sm text-ink/60 leading-relaxed">
                            <p><strong className="text-ink">1. Start with your five basics.</strong> Your most worn pieces first. Better outfits, faster.</p>
                            <p><strong className="text-ink">2. Snap a few at once.</strong> Lay up to 3 pieces on your bed and take one clear photo.</p>
                            <p><strong className="text-ink">3. Check and save.</strong> Tweak names, seasons and moods, then add each piece.</p>
                        </div>
                    </div>
                </div>
            )}

            {/* Analysis Results Overlay */}
            {selectedImage && (
                <div className="relative z-50 flex-1 flex items-center justify-center px-6">
                    {isAnalyzing ? (
                        <div className="bg-black/70 backdrop-blur-xl rounded-2xl p-6 w-full max-w-md text-center border border-white/10 shadow-xl">
                            <Loader2 className="w-10 h-10 text-lime animate-spin mx-auto mb-3" />
                            <p className="text-white font-medium">Taking a good look…</p>
                            <p className="text-white/50 text-sm mt-1">Spotting pieces, colors and styles.</p>
                        </div>
                    ) : currentItem ? (
                        <div className="bg-black/60 backdrop-blur-xl rounded-2xl w-full max-w-md border border-white/10 max-h-[82vh] overflow-y-auto no-scrollbar shadow-2xl">
                            {/* Header with counter */}
                            <div className="flex items-center justify-between p-5 pb-3">
                                <div className="flex items-center gap-3 text-white">
                                    <div className="flex items-center gap-2">
                                        {unreadable
                                            ? <AlertCircle className="w-5 h-5 text-white" />
                                            : <CheckCircle className="w-5 h-5 text-lime" />}
                                        <span className="font-medium">{unreadable ? 'Couldn’t read this photo' : 'Found it!'}</span>
                                    </div>
                                </div>
                                {totalItems > 1 && (
                                    <span className="text-xs font-bold px-2.5 py-1 bg-lime text-ink rounded-full">
                                        Item {currentItemIndex + 1} of {totalItems}
                                    </span>
                                )}
                            </div>

                            <div className="px-5 pb-5 space-y-4">
                                {unreadable && (
                                    <p role="alert" className="text-sm text-white/80">
                                        Retake it, or name the piece and check its details yourself.
                                    </p>
                                )}
                                {(hasHeavyOverlap || (currentItem.detectionConfidence ?? 1) < 0.45) && (
                                    <div className="rounded-xl border border-amber-300/40 bg-amber-300/15 px-3 py-2 text-xs text-amber-100">
                                        This one is a little hard to make out. A retake gives a cleaner photo.
                                    </div>
                                )}
                                {/* Compact crop entry point */}
                                {selectedImage && (
                                    <div className="space-y-2">
                                        <label className="block text-xs font-medium text-white/60">Your photo</label>
                                        <button
                                            type="button"
                                            onClick={openCropEditor}
                                            className="group flex w-full items-center gap-3 rounded-xl border border-white/15 bg-white/10 p-3 text-left transition-colors hover:bg-white/15 active:scale-[0.98]"
                                        >
                                            <span className="relative block h-20 w-20 flex-shrink-0 overflow-hidden rounded-lg border border-white/20 bg-black/40">
                                                <img
                                                    src={confirmedCropItems[currentItemIndex] && cropPreviewImage ? cropPreviewImage : currentItem.imageUrl || selectedImage}
                                                    alt="Detected item crop"
                                                    className="h-full w-full object-cover"
                                                />
                                            </span>
                                            <span className="min-w-0">
                                                <span className="block text-sm font-semibold text-white">Adjust the photo</span>
                                                <span className="mt-1 block text-xs leading-relaxed text-white/60">
                                                    Tap the photo to crop it.
                                                </span>
                                            </span>
                                        </button>
                                    </div>
                                )}
                                {/* Item Name — user-editable */}
                                <div>
                                    <label htmlFor="scan-item-name" className="block text-xs font-medium text-white/60 mb-1.5">Name</label>
                                    <input
                                        id="scan-item-name"
                                        type="text"
                                        value={itemName}
                                        onChange={e => setItemName(e.target.value)}
                                        placeholder="e.g. Navy crew neck tee"
                                        className="w-full rounded-xl bg-black/50 border border-white/20 text-white placeholder-white/30 p-3 text-sm focus:ring-2 focus:ring-lime/60 focus:border-lime outline-none"
                                    />
                                </div>

                                {/* Category + Detected Color */}
                                <div className="grid grid-cols-2 gap-3 items-center">
                                    <div className="relative w-full">
                                        <select
                                            aria-label="Category"
                                            value={currentItem.category}
                                            onChange={(e) => {
                                                const updated = [...detectedItems];
                                                updated[currentItemIndex] = { ...currentItem, category: e.target.value as ClothingCategory };
                                                setDetectedItems(updated);
                                            }}
                                            className="w-full h-[30px] rounded-lg bg-black/50 border border-white/20 text-white pl-2.5 pr-8 text-[11px] appearance-none focus:ring-2 focus:ring-lime/60 focus:border-lime outline-none"
                                        >
                                            {Object.values(ClothingCategory).map(cat => (
                                                <option key={cat} value={cat} className="text-black">{cat.charAt(0).toUpperCase() + cat.slice(1)}</option>
                                            ))}
                                        </select>
                                        <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-white/70 pointer-events-none" />
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => setColorSheetOpen((o) => !o)}
                                        className="w-full flex items-center justify-center gap-2 bg-white/10 backdrop-blur-md text-white px-3 py-1.5 rounded-lg border border-lime/50 h-[30px] hover:bg-white/20 transition-colors"
                                    >
                                        <div className="w-4 h-4 rounded-full border border-white/20" style={{ backgroundColor: currentItem.colorHex || '#000' }} />
                                        <span className="text-xs font-semibold uppercase tracking-wide capitalize">{currentItem.color}</span>
                                        <ChevronDown className="w-3 h-3 text-white/60" />
                                    </button>
                                </div>

                                {/* Color palette — editable (snap-to-name, no hex shown); logs correction on save */}
                                {colorSheetOpen && (
                                    <div className="grid grid-cols-4 gap-2">
                                        {COLOR_PALETTE.map((c) => {
                                            const selected = currentItem.color === c.name;
                                            return (
                                                <button
                                                    key={c.name}
                                                    type="button"
                                                    onClick={() => {
                                                        const updated = [...detectedItems];
                                                        updated[currentItemIndex] = { ...currentItem, color: c.name, colorHex: c.hex, colorSource: 'user' };
                                                        setDetectedItems(updated);
                                                        setColorSheetOpen(false);
                                                    }}
                                                    className={`flex flex-col items-center gap-1 p-1.5 rounded-lg border transition-colors ${selected ? 'border-lime bg-white/15' : 'border-white/15 hover:bg-white/10'}`}
                                                >
                                                    <span className="w-6 h-6 rounded-md border border-white/20" style={{ backgroundColor: c.hex }} />
                                                    <span className="text-[10px] font-semibold text-white/80">{c.name}</span>
                                                </button>
                                            );
                                        })}
                                    </div>
                                )}

                                {/* Wear more: feeds the stylist's priority list straight away */}
                                <button
                                    type="button"
                                    onClick={() => setWearMore((w) => !w)}
                                    aria-pressed={wearMore}
                                    className={`w-full flex items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors ${wearMore ? 'border-lime bg-lime/15' : 'border-white/20 bg-white/5'}`}
                                >
                                    <span className={`flex-none w-8 h-8 rounded-full flex items-center justify-center ${wearMore ? 'bg-lime text-ink' : 'bg-white/10 text-white/70'}`}>
                                        <Star className={`w-4 h-4 ${wearMore ? 'fill-ink' : ''}`} />
                                    </span>
                                    <span className="min-w-0">
                                        <span className="block text-sm font-semibold text-white">I want to wear this more</span>
                                        <span className="block text-[11px] text-white/55">Your stylist will work it into your looks.</span>
                                    </span>
                                </button>

                                {/* Seasons + moods: AI-filled, folded away unless you want to change them */}
                                <button
                                    type="button"
                                    onClick={() => setShowDetails((v) => !v)}
                                    aria-expanded={showDetails}
                                    className="w-full flex items-center justify-between text-xs font-semibold text-white/60"
                                >
                                    <span className="truncate">
                                        {showDetails ? 'Seasons and moods' : `${selectedSeasons.length ? selectedSeasons.join(', ') : 'All seasons'} · ${selectedMoods.length ? selectedMoods.map((id) => MOODS.find((m) => m.id === id)?.name ?? id).join(', ') : 'any mood'}`}
                                    </span>
                                    <span className="flex-none inline-flex items-center gap-1 text-lime">
                                        {showDetails ? 'Hide' : 'Edit'} <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showDetails ? 'rotate-180' : ''}`} />
                                    </span>
                                </button>
                                {showDetails && (
                                    <div className="space-y-4">
                                {/* Season Tags — selectable */}
                                    <div>
                                        <label className="block text-xs font-medium text-white/60 mb-1.5">Seasons</label>
                                        <div className="flex flex-wrap gap-2">
                                            {ALL_SEASONS.map((s) => (
                                                <button
                                                    key={s}
                                                    onClick={() => toggleSeason(s)}
                                                    className={`text-xs min-h-10 px-3 rounded-full capitalize font-semibold transition-[color,background-color,border-color,box-shadow,transform,opacity] active:scale-95 ${selectedSeasons.includes(s)
                                                        ? 'bg-lime text-ink border border-lime shadow-md'
                                                        : 'bg-white/10 text-white/60 border border-white/20 hover:border-white/40'
                                                        }`}
                                                >
                                                    {s}
                                                </button>
                                            ))}
                                        </div>
                                    </div>

                                    {/* Mood Tags — multi-select */}
                                    <div>
                                        <label className="block text-xs font-medium text-white/60 mb-1.5">Moods (pick any)</label>
                                        <div className="flex flex-wrap gap-2">
                                            {MOODS.map((m) => (
                                                <button
                                                    key={m.id}
                                                    onClick={() => toggleMood(m.id)}
                                                    className={`text-xs min-h-10 px-3 rounded-full font-semibold transition-[color,background-color,border-color,box-shadow,transform,opacity] active:scale-95 ${selectedMoods.includes(m.id)
                                                        ? 'bg-lime text-ink border border-lime shadow-md'
                                                        : 'bg-white/10 text-white/60 border border-white/20 hover:border-white/40'
                                                        }`}
                                                >
                                                    {m.name}
                                                </button>
                                            ))}
                                        </div>
                                    </div>

                                    </div>
                                )}

                                {/* Actions */}
                                <div className="flex gap-3 pt-1">
                                    <button
                                        onClick={handleReset}
                                        className="px-4 py-3 bg-white/10 border border-white/20 text-white rounded-xl font-semibold hover:bg-white/20 transition-[color,background-color,border-color,box-shadow,transform,opacity] active:scale-[0.97] text-sm"
                                    >
                                        Retake
                                    </button>
                                    {totalItems > 1 && (
                                        <button
                                            onClick={handleSkip}
                                            className="px-4 py-3 bg-white/10 border border-white/20 text-white/70 rounded-xl font-semibold hover:bg-white/20 transition-[color,background-color,border-color,box-shadow,transform,opacity] active:scale-[0.97] text-sm"
                                        >
                                            Skip
                                        </button>
                                    )}
                                    <button
                                        onClick={() => void handleSaveAndContinue()}
                                        disabled={isSaving || (unreadable && !itemName.trim())}
                                        className="flex-1 py-3 bg-lime text-ink rounded-full font-bold hover:bg-lime/90 transition-[color,background-color,border-color,box-shadow,transform,opacity] active:scale-[0.97] shadow-lg flex items-center justify-center gap-2 border border-ink/20 text-sm disabled:opacity-60"
                                    >
                                        {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : isLastItem ? 'Add to closet' : 'Add & next'}
                                    </button>
                                </div>
                                {!isLastItem && (
                                    <button
                                        type="button"
                                        onClick={() => void handleAddAll()}
                                        disabled={isSaving}
                                        className="w-full py-2.5 rounded-full border border-lime/60 text-lime text-sm font-bold disabled:opacity-60"
                                    >
                                        Add all {totalItems - currentItemIndex} as the AI filled them in
                                    </button>
                                )}
                            </div>
                        </div>
                    ) : null}
                </div>
            )}

            {isCropEditorOpen && selectedImage && currentItem && (
                <div className="absolute inset-0 z-[120] flex flex-col bg-black">
                    <div
                        className="relative z-10 flex items-center justify-between px-4 pb-3"
                        style={{ paddingTop: `calc(${safeAreaTop} + 8px)` }}
                    >
                        <button
                            onClick={cancelCropEditor}
                            className="flex h-11 w-11 items-center justify-center rounded-full bg-white/10 text-white backdrop-blur-md transition-colors hover:bg-white/20 active:scale-[0.96]"
                            aria-label="Cancel crop"
                        >
                            <X className="h-5 w-5" />
                        </button>
                        <div className="text-center">
                            <p className="text-sm font-semibold text-white">Crop your photo</p>
                            <p className="text-xs text-white/60">Drag to move. Pull the corners to resize.</p>
                        </div>
                        <button
                            onClick={confirmCropEditor}
                            className="flex h-11 w-11 items-center justify-center rounded-full bg-lime text-ink shadow-lg transition-transform active:scale-[0.96]"
                            aria-label="Confirm crop"
                        >
                            <Check className="h-5 w-5" />
                        </button>
                    </div>

                    <div className="relative z-10 flex flex-1 items-center justify-center px-4">
                        <div
                            ref={focusViewportRef}
                            onMouseDown={(e) => {
                                e.preventDefault();
                                startFocusDrag(e.clientX, e.clientY);
                            }}
                            onTouchStart={(e) => {
                                const firstTouch = e.touches[0];
                                if (!firstTouch) return;
                                e.preventDefault();
                                startFocusDrag(firstTouch.clientX, firstTouch.clientY);
                            }}
                            className={`relative max-h-[64vh] overflow-hidden rounded-2xl border border-white/20 bg-black touch-none select-none ${isDraggingFocus ? 'cursor-grabbing' : 'cursor-grab'}`}
                            style={{
                                aspectRatio: `${originalImageAspect} / 1`,
                                width: `min(100%, 28rem, calc(64vh * ${originalImageAspect}))`,
                            }}
                        >
                            <img
                                src={selectedImage}
                                alt="Crop source"
                                className="h-full w-full object-contain pointer-events-none select-none"
                                style={{
                                    objectPosition: `${currentFocus.x}% ${currentFocus.y}%`,
                                    transform: `scale(${currentFocus.zoom})`,
                                    transformOrigin: `${currentFocus.x}% ${currentFocus.y}%`,
                                }}
                            />
                            <div
                                className="absolute inset-0 pointer-events-none"
                                style={{
                                    backgroundImage:
                                        'linear-gradient(to right, rgba(255,255,255,0.22) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.22) 1px, transparent 1px)',
                                    backgroundSize: '33.333% 33.333%',
                                }}
                            />
                            <div
                                className="absolute border-2 border-white shadow-[0_0_0_9999px_rgba(0,0,0,0.28)]"
                                style={{
                                    left: `${currentFocus.roi.x}%`,
                                    top: `${currentFocus.roi.y}%`,
                                    width: `${currentFocus.roi.width}%`,
                                    height: `${currentFocus.roi.height}%`,
                                }}
                                onMouseDown={(e) => {
                                    e.stopPropagation();
                                    e.preventDefault();
                                    startRoiDrag('move', e.clientX, e.clientY);
                                }}
                                onTouchStart={(e) => {
                                    const firstTouch = e.touches[0];
                                    if (!firstTouch) return;
                                    e.stopPropagation();
                                    e.preventDefault();
                                    startRoiDrag('move', firstTouch.clientX, firstTouch.clientY);
                                }}
                            >
                                {(['nw', 'ne', 'se', 'sw'] as RoiHandle[]).map((handle) => {
                                    const positions: Record<RoiHandle, string> = {
                                        nw: 'left-0 top-0',
                                        ne: 'right-0 top-0',
                                        se: 'right-0 bottom-0',
                                        sw: 'left-0 bottom-0',
                                        n: '',
                                        e: '',
                                        s: '',
                                        w: '',
                                    };
                                    return (
                                        <button
                                            key={handle}
                                            type="button"
                                            onMouseDown={(e) => {
                                                e.stopPropagation();
                                                e.preventDefault();
                                                startRoiDrag('resize', e.clientX, e.clientY, handle);
                                            }}
                                            onTouchStart={(e) => {
                                                const firstTouch = e.touches[0];
                                                if (!firstTouch) return;
                                                e.stopPropagation();
                                                e.preventDefault();
                                                startRoiDrag('resize', firstTouch.clientX, firstTouch.clientY, handle);
                                            }}
                                            className={`absolute h-5 w-5 rounded-full bg-white shadow-md ring-1 ring-black/30 ${positions[handle]}`}
                                            style={{
                                                transform:
                                                    handle === 'nw' ? 'translate(-50%, -50%)' :
                                                        handle === 'ne' ? 'translate(50%, -50%)' :
                                                            handle === 'se' ? 'translate(50%, 50%)' :
                                                                'translate(-50%, 50%)',
                                            }}
                                            aria-label={`Resize crop ${handle}`}
                                        />
                                    );
                                })}
                            </div>
                        </div>
                    </div>

                    <div
                        className="relative z-10 px-5 pt-4"
                        style={{ paddingBottom: `calc(${safeAreaBottom} + 16px)` }}
                    >
                        <div className="mx-auto flex max-w-md items-center gap-3 rounded-2xl bg-white/10 px-4 py-3 backdrop-blur-md">
                            <span className="text-sm font-semibold text-white/80">-</span>
                            <input
                                type="range"
                                aria-label="Zoom"
                                min={1}
                                max={2.2}
                                step={0.02}
                                value={currentFocus.zoom}
                                onChange={(e) => {
                                    const next = Number(e.target.value);
                                    setFocusCalibrations(prev => ({
                                        ...prev,
                                        [currentItemIndex]: { ...currentFocus, zoom: next },
                                    }));
                                }}
                                className="flex-1"
                            />
                            <span className="text-sm font-semibold text-white/80">+</span>
                        </div>
                    </div>
                </div>
            )}

            {/* Bottom Controls — camera live view */}
            {!selectedImage && (
                <div
                    className="relative z-50 mt-auto bg-gradient-to-t from-black/90 via-black/60 to-transparent pt-12 px-8"
                    style={{ paddingBottom: `calc(${safeAreaBottom} + 28px)` }}
                >
                    <div className="flex items-center justify-between gap-6 max-w-md mx-auto">
                        {/* Gallery thumbnail */}
                        <button
                            onClick={() => fileInputRef.current?.click()}
                            aria-label="Choose a photo from your gallery"
                            className="w-14 h-14 rounded-2xl border border-white/30 overflow-hidden bg-black/40 backdrop-blur-md flex items-center justify-center hover:border-white/60 hover:bg-white/10 transition-[color,background-color,border-color,box-shadow,transform,opacity]"
                        >
                            <Images className="w-6 h-6 text-white/80" />
                        </button>

                        {/* Capture button */}
                        <div className="flex flex-col items-center group">
                            <button
                                onClick={capturePhoto}
                                aria-label="Take photo" className="w-20 h-20 rounded-full bg-white/10 flex items-center justify-center border-[3px] border-white active:scale-95 transition-[color,background-color,border-color,box-shadow,transform,opacity] group-hover:bg-white/20"
                            >
                                <div className="w-16 h-16 rounded-full bg-white flex items-center justify-center shadow-[0_0_20px_rgba(255,255,255,0.3)] transition-transform group-active:scale-90">
                                </div>
                            </button>
                            <span className="text-white/80 text-[11px] mt-3 font-bold tracking-[0.25em] uppercase drop-shadow-md">Capture</span>
                        </div>

                        {/* Flash toggle: hidden (space kept, so Capture stays centred) where the camera has no torch */}
                        <button
                            onClick={toggleTorch}
                            aria-label="Flash"
                            aria-pressed={torchOn}
                            className={`w-14 h-14 rounded-2xl backdrop-blur-md border flex items-center justify-center active:scale-[0.97] motion-reduce:active:scale-100 transition-[color,background-color,border-color,transform] ${torchSupported ? '' : 'invisible'} ${torchOn ? 'bg-white text-black border-white' : 'bg-black/40 text-white/80 border-white/30'}`}
                        >
                            <Zap className={`w-6 h-6 ${torchOn ? 'fill-current' : ''}`} />
                        </button>
                    </div>
                </div>
            )}

            {/* Hidden file input */}
            {/* Saved: offer a look built around the new piece right away */}
            {doneSummary && (
                <div className="absolute inset-0 z-[130] flex items-center justify-center p-6 bg-black/70 backdrop-blur-sm">
                    <div className="w-full max-w-sm bg-paper rounded-[28px] border-[1.5px] border-ink p-6 text-center animate-scale-in">
                        <CheckCircle2 className="w-10 h-10 text-ink mx-auto mb-3" />
                        <h3 className="font-display text-xl font-extrabold text-ink">
                            {doneSummary.length === 1 ? 'In your closet!' : `${doneSummary.length} new pieces!`}
                        </h3>
                        <p className="text-sm text-ink/60 mt-1">Want to see what it goes with?</p>
                        <button type="button" onClick={styleNewPiece} className="mt-5 w-full h-12 rounded-full bg-ink text-paper text-sm font-bold inline-flex items-center justify-center gap-2">
                            <Sparkles className="w-4 h-4" /> Style the {doneSummary[0].name.toLowerCase()}
                        </button>
                        <button
                            type="button"
                            onClick={() => { savedRef.current = []; setDoneSummary(null); handleReset(); }}
                            className="mt-2 w-full h-11 rounded-full border-[1.5px] border-ink text-sm font-bold text-ink"
                        >
                            Scan another
                        </button>
                        <button type="button" onClick={seeCloset} className="mt-1 w-full h-11 rounded-full text-sm font-bold text-ink/70">
                            See my closet
                        </button>
                    </div>
                </div>
            )}

            <input type="file" ref={fileInputRef} className="hidden" accept="image/*" multiple onChange={handleFileSelect} />
        </div>
    );
};
