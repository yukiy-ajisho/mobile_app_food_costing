import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Dimensions,
  FlatList,
  Image,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import PdfThumbnail from 'react-native-pdf-thumbnail';
import DocumentScanner, {
  ResponseType,
  ScanDocumentResponseStatus,
} from 'react-native-document-scanner-plugin';
import { convertImageUrisToMergedPdf } from '../lib/imageToPdf';
import { MAX_INVOICE_PHOTOS } from '../lib/invoiceConstants';
import { supabase } from '../lib/supabase';
import { Tenant, useAuth } from '../context/AuthContext';

const EDGE_FUNCTION_URL =
  process.env.EXPO_PUBLIC_SUPABASE_URL + '/functions/v1/upload-invoice';

const SCROLL_HORIZONTAL_PADDING = 20;
const GRID_GAP = 8;
/** Must match `styles.imagePicker` horizontal padding (both sides). */
const IMAGE_PICKER_PADDING_H = 10;

function isPdfUri(uri: string): boolean {
  const path = uri.split('?')[0]?.split('#')[0] ?? '';
  return path.toLowerCase().endsWith('.pdf');
}

type AssetKind = 'image' | 'pdf';
type PickedAssetInput = {
  uri: string;
  kind?: AssetKind;
};

export default function UploadScreen({
  tenants,
  tenant,
}: {
  tenants: Tenant[];
  tenant: Tenant;
}) {
  const { signOut, setTenant } = useAuth();

  const [tenantModalVisible, setTenantModalVisible] = useState(false);
  /** Selection order = PDF page order (append from library / camera / PDF). */
  const [assetUris, setAssetUris] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const [assetKindsByUri, setAssetKindsByUri] = useState<Record<string, AssetKind>>({});
  const [pdfThumbnailByUri, setPdfThumbnailByUri] = useState<Record<string, string>>({});
  const generatingPdfThumbsRef = useRef<Set<string>>(new Set());

  const frameWidth = useMemo(() => {
    return Dimensions.get('window').width - SCROLL_HORIZONTAL_PADDING * 2;
  }, []);

  const cellWidth = useMemo(() => {
    const inner = frameWidth - IMAGE_PICKER_PADDING_H * 2;
    return (inner - GRID_GAP) / 2;
  }, [frameWidth]);

  const canSubmit = assetUris.length > 0;
  const atCapacity = assetUris.length >= MAX_INVOICE_PHOTOS;
  const hasSelection = selected.size > 0;
  const gridRows = useMemo(() => {
    const rows: Array<Array<{ uri: string; index: number }>> = [];
    for (let i = 0; i < assetUris.length; i += 2) {
      rows.push([
        { uri: assetUris[i], index: i },
        ...(assetUris[i + 1] ? [{ uri: assetUris[i + 1], index: i + 1 }] : []),
      ]);
    }
    return rows;
  }, [assetUris]);

  const isPdfAsset = (uri: string): boolean =>
    assetKindsByUri[uri] === 'pdf' || isPdfUri(uri);

  const mergePickedAssets = (assets: PickedAssetInput[]) => {
    if (!assets.length) return;
    const uris = assets
      .map((a) => a.uri)
      .filter((uri): uri is string => typeof uri === 'string' && uri.length > 0);
    if (!uris.length) return;

    setAssetKindsByUri((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const asset of assets) {
        const resolved: AssetKind =
          asset.kind === 'pdf' || (asset.kind !== 'image' && isPdfUri(asset.uri))
            ? 'pdf'
            : 'image';
        if (next[asset.uri] !== resolved) {
          next[asset.uri] = resolved;
          changed = true;
        }
      }
      return changed ? next : prev;
    });

    setAssetUris((prev) => {
      const uniqueNewFromPicker = [...new Set(uris)].filter((u) => !prev.includes(u));
      const seen = new Set(prev);
      const next = [...prev];
      for (const u of uris) {
        if (next.length >= MAX_INVOICE_PHOTOS) break;
        if (!seen.has(u)) {
          seen.add(u);
          next.push(u);
        }
      }
      const added = next.length - prev.length;
      if (uniqueNewFromPicker.length > added) {
        setTimeout(() => {
          Alert.alert(
            'Limit',
            `You can add up to ${MAX_INVOICE_PHOTOS} items. Extra selections were not added.`,
          );
        }, 0);
      }
      return next;
    });
  };

  useEffect(() => {
    const active = new Set(assetUris);
    setAssetKindsByUri((prev) => {
      let changed = false;
      const next: Record<string, AssetKind> = {};
      for (const [uri, kind] of Object.entries(prev)) {
        if (active.has(uri)) next[uri] = kind;
        else changed = true;
      }
      return changed ? next : prev;
    });
    setPdfThumbnailByUri((prev) => {
      let changed = false;
      const next: Record<string, string> = {};
      for (const [uri, thumbUri] of Object.entries(prev)) {
        if (active.has(uri)) next[uri] = thumbUri;
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [assetUris]);

  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    let cancelled = false;
    const pdfUris = assetUris.filter((uri) => isPdfAsset(uri));

    for (const uri of pdfUris) {
      if (pdfThumbnailByUri[uri] || generatingPdfThumbsRef.current.has(uri)) continue;
      generatingPdfThumbsRef.current.add(uri);
      PdfThumbnail.generate(uri, 0, 90)
        .then((result) => {
          if (cancelled || !result?.uri) return;
          setPdfThumbnailByUri((prev) =>
            prev[uri] ? prev : { ...prev, [uri]: result.uri },
          );
        })
        .catch(() => {
          /* Keep PDF placeholder if thumbnail generation fails. */
        })
        .finally(() => {
          generatingPdfThumbsRef.current.delete(uri);
        });
    }

    return () => {
      cancelled = true;
    };
  }, [assetKindsByUri, assetUris, pdfThumbnailByUri]);

  const alertAtCapacity = () => {
    Alert.alert(
      'Limit',
      `You already have ${MAX_INVOICE_PHOTOS} photos selected. Remove some before adding more.`,
    );
  };

  const showAddMenu = () => {
    if (selectMode) return;
    if (atCapacity) {
      alertAtCapacity();
      return;
    }
    const buttons: {
      text: string;
      style?: 'cancel' | 'destructive' | 'default';
      onPress?: () => void;
    }[] = [
      { text: 'Take Photo', onPress: () => pickImage() },
      { text: 'Choose from Library', onPress: () => pickFromLibrary() },
      { text: 'Choose from Files', onPress: () => pickFromDocuments() },
    ];
    if (Platform.OS === 'ios') {
      buttons.push({ text: 'Scan Document', onPress: () => pickScanDocument() });
    }
    buttons.push({ text: 'Cancel', style: 'cancel' });
    Alert.alert('Select Photo', '', buttons);
  };

  const pickImage = async () => {
    if (selectMode) return;
    if (atCapacity) {
      alertAtCapacity();
      return;
    }

    const { status } = await ImagePicker.requestCameraPermissionsAsync();
    if (status !== 'granted') {
      Alert.alert('Permission Error', 'Camera access permission is required.');
      return;
    }
    const result = await ImagePicker.launchCameraAsync({
      mediaTypes: ['images'],
      quality: 0.85,
      allowsEditing: false,
    });

    if (result.canceled || !result.assets?.length) return;
    mergePickedAssets(result.assets.map((a) => ({ uri: a.uri, kind: 'image' })));
  };

  const pickFromDocuments = async () => {
    if (selectMode) return;
    if (atCapacity) {
      alertAtCapacity();
      return;
    }
    const remaining = MAX_INVOICE_PHOTOS - assetUris.length;
    const result = await DocumentPicker.getDocumentAsync({
      type: ['image/*', 'application/pdf'],
      multiple: true,
      copyToCacheDirectory: true,
    });
    if (result.canceled || !result.assets?.length) return;
    if (result.assets.length > remaining) {
      setTimeout(() => {
        Alert.alert(
          'Limit',
          `You can add up to ${remaining} more item(s). Only the first ${remaining} were added.`,
        );
      }, 0);
    }
    mergePickedAssets(
      result.assets.slice(0, remaining).map((a) => ({
        uri: a.uri,
        kind:
          a.mimeType === 'application/pdf' ||
          a.name?.toLowerCase().endsWith('.pdf') ||
          isPdfUri(a.uri)
            ? 'pdf'
            : 'image',
      })),
    );
  };

  const pickFromLibrary = async () => {
    if (selectMode) return;
    if (atCapacity) {
      alertAtCapacity();
      return;
    }
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== 'granted') {
      Alert.alert('Permission Error', 'Photo library access permission is required.');
      return;
    }
    const remaining = MAX_INVOICE_PHOTOS - assetUris.length;
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      selectionLimit: remaining,
      ...(Platform.OS === 'ios' ? { orderedSelection: true as const } : {}),
      quality: 0.85,
      allowsEditing: false,
    });
    if (result.canceled || !result.assets?.length) return;
    mergePickedAssets(result.assets.map((a) => ({ uri: a.uri, kind: 'image' })));
  };

  const pickScanDocument = async () => {
    if (selectMode) return;
    if (atCapacity) {
      alertAtCapacity();
      return;
    }
    const remaining = MAX_INVOICE_PHOTOS - assetUris.length;
    if (remaining <= 0) {
      alertAtCapacity();
      return;
    }

    const result = await DocumentScanner.scanDocument({
      responseType: ResponseType.ImageFilePath,
      croppedImageQuality: 100,
    });

    if (
      result.status !== ScanDocumentResponseStatus.Success ||
      !result.scannedImages?.length
    ) {
      return;
    }

    if (result.scannedImages.length > remaining) {
      Alert.alert(
        'Limit',
        `You can add up to ${remaining} more item(s). Only the first ${remaining} were added.`,
      );
    }

    mergePickedAssets(result.scannedImages.slice(0, remaining).map((uri) => ({ uri, kind: 'image' })));
  };

  const exitSelectMode = () => {
    setSelectMode(false);
    setSelected(new Set());
  };

  const enterSelectMode = () => {
    if (assetUris.length === 0) return;
    setSelectMode(true);
    setSelected(new Set());
  };

  const toggleSelectIndex = (index: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const selectAll = () => {
    setSelected(new Set(assetUris.map((_, i) => i)));
  };

  const deleteSelected = () => {
    if (!hasSelection) return;
    setAssetUris((prev) => prev.filter((_, i) => !selected.has(i)));
    exitSelectMode();
  };

  const handleUpload = async () => {
    if (!canSubmit) return;
    setUploading(true);
    setSuccessMessage(null);

    let disposePdf: (() => Promise<void>) | undefined;

    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) {
        Alert.alert('Error', 'Session is invalid. Please sign in again.');
        return;
      }

      const { pdfUri, pdfFileName, dispose } = await convertImageUrisToMergedPdf(assetUris);
      disposePdf = dispose;

      const formData = new FormData();

      formData.append('file', {
        uri: pdfUri,
        name: pdfFileName,
        type: 'application/pdf',
      } as unknown as Blob);

      formData.append('tenant_id', tenant.tenant_id);

      const response = await fetch(EDGE_FUNCTION_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
        },
        body: formData,
      });

      const json = await response.json();

      if (!response.ok) {
        Alert.alert('Upload Error', json.error ?? `HTTP ${response.status}`);
        return;
      }

      setSuccessMessage('Invoice PDF uploaded. Date and amount can be completed on the web.');
      setAssetUris([]);
      setAssetKindsByUri({});
      setPdfThumbnailByUri({});
      generatingPdfThumbsRef.current.clear();
      exitSelectMode();
    } catch (e) {
      const message =
        e instanceof Error ? e.message : 'Could not convert images or upload. Please try again.';
      Alert.alert('Upload Error', message);
    } finally {
      if (disposePdf) {
        try {
          await disposePdf();
        } catch {
          /* ignore */
        }
      }
      setUploading(false);
    }
  };

  const renderThumb = ({ item: uri, index }: { item: string; index: number }) => {
    const isSelected = selected.has(index);
    const isPdf = isPdfAsset(uri);
    const pdfThumbUri = pdfThumbnailByUri[uri];
    return (
      <TouchableOpacity
        style={[styles.thumbCell, { width: cellWidth }]}
        onPress={() => {
          if (selectMode) toggleSelectIndex(index);
          else showAddMenu();
        }}
        activeOpacity={0.85}
        disabled={false}
      >
        <View style={styles.thumbInner}>
          {isPdf && pdfThumbUri ? (
            <Image source={{ uri: pdfThumbUri }} style={styles.thumbImage} resizeMode="cover" />
          ) : isPdf ? (
            <View style={styles.pdfThumb}>
              <Text style={styles.pdfThumbText}>PDF</Text>
            </View>
          ) : (
            <Image source={{ uri }} style={styles.thumbImage} resizeMode="cover" />
          )}
          {selectMode && isSelected ? (
            <View style={styles.checkBadge}>
              <Text style={styles.checkBadgeText}>✓</Text>
            </View>
          ) : null}
        </View>
      </TouchableOpacity>
    );
  };

  return (
    <View style={styles.root}>
      <ScrollView style={styles.container} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.header}>
          <View style={styles.headerTitleBlock}>
            <Text style={styles.title}>Invoice Upload</Text>
          </View>
          <TouchableOpacity onPress={signOut} style={styles.signOutButton}>
            <Text style={styles.signOutText}>Sign Out</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.section}>
          <Text style={styles.label}>Store</Text>
          {tenants.length <= 1 ? (
            <View style={[styles.inputButton, styles.inputButtonFilled]}>
              <Text style={styles.inputButtonText}>{tenant.name}</Text>
            </View>
          ) : (
            <TouchableOpacity
              style={[styles.inputButton, styles.inputButtonFilled]}
              onPress={() => setTenantModalVisible(true)}
              activeOpacity={0.7}
            >
              <Text style={styles.inputButtonText} numberOfLines={1}>
                {tenant.name}
              </Text>
              <Text style={styles.inputButtonIcon}>▾</Text>
            </TouchableOpacity>
          )}
        </View>

        {successMessage && (
          <View style={styles.successBanner}>
            <Text style={styles.successText}>✓ {successMessage}</Text>
          </View>
        )}

        <View style={styles.section}>
          <View style={styles.sectionHeaderRow}>
            <Text style={styles.label}>Document</Text>
            {assetUris.length > 0 ? (
              !selectMode ? (
                <TouchableOpacity
                  style={[styles.controlPill, styles.selectPill]}
                  onPress={enterSelectMode}
                  activeOpacity={0.8}
                >
                  <Text style={styles.selectPillText}>Select</Text>
                </TouchableOpacity>
              ) : (
                <View style={styles.topControlsRow}>
                  <TouchableOpacity
                    onPress={selectAll}
                    hitSlop={8}
                    style={[styles.controlPill, styles.allPill]}
                    activeOpacity={0.8}
                  >
                    <Text style={styles.allPillText}>All</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={exitSelectMode}
                    hitSlop={8}
                    style={[styles.controlPill, styles.closePill]}
                    activeOpacity={0.8}
                  >
                    <Text style={styles.closePillText}>×</Text>
                  </TouchableOpacity>
                </View>
              )
            ) : null}
          </View>
          <View style={styles.imagePickerWrap}>
            <View style={[styles.imagePicker, assetUris.length > 0 && styles.imagePickerFilled]}>
              {assetUris.length === 0 ? (
                <TouchableOpacity
                  style={styles.emptyPickerTap}
                  onPress={showAddMenu}
                  activeOpacity={0.7}
                  disabled={selectMode}
                >
                  <View style={styles.imagePlaceholder}>
                    <Text style={styles.imagePlaceholderIcon}>📷</Text>
                    <Text style={styles.imagePlaceholderText}>Tap to select photos</Text>
                    <Text style={styles.imagePlaceholderSub}>
                      Up to {MAX_INVOICE_PHOTOS} items · camera, library, files, or scan
                    </Text>
                  </View>
                </TouchableOpacity>
              ) : (
                <View style={styles.documentGridOverlayHost}>
                  <ScrollView
                    style={styles.gridScrollArea}
                    contentContainerStyle={
                      !selectMode && !atCapacity ? styles.gridScrollContentWithFab : undefined
                    }
                    showsVerticalScrollIndicator
                  >
                    {gridRows.map((row, rowIndex) => (
                      <View key={`row-${rowIndex}`} style={styles.gridRow}>
                        {row.map(({ uri, index }) => (
                          <View key={`item-${index}`}>{renderThumb({ item: uri, index })}</View>
                        ))}
                        {row.length === 1 ? <View style={[styles.thumbCell, { width: cellWidth }]} /> : null}
                      </View>
                    ))}
                  </ScrollView>
                  {!selectMode && !atCapacity ? (
                    <View style={styles.addDocumentsOverlayWrap} pointerEvents="box-none">
                      <TouchableOpacity
                        style={[styles.controlPill, styles.selectPill]}
                        onPress={showAddMenu}
                        activeOpacity={0.8}
                      >
                        <Text style={styles.selectPillText}>Add documents</Text>
                      </TouchableOpacity>
                    </View>
                  ) : null}
                </View>
              )}
            </View>
          </View>
          {assetUris.length > 0 ? (
            <View style={styles.metaRow}>
              <Text style={styles.photoCount}>
                {assetUris.length}/{MAX_INVOICE_PHOTOS} items
              </Text>
              {selectMode ? (
                <TouchableOpacity
                  style={[styles.trashButton, styles.metaTrashButton]}
                  onPress={deleteSelected}
                  activeOpacity={hasSelection ? 0.75 : 1}
                  disabled={!hasSelection}
                >
                  <Feather
                    name="trash-2"
                    size={20}
                    color={hasSelection ? '#EF4444' : '#9CA3AF'}
                  />
                </TouchableOpacity>
              ) : null}
            </View>
          ) : null}
        </View>

        <TouchableOpacity
          style={[styles.submitButton, !canSubmit && styles.submitButtonDisabled]}
          onPress={handleUpload}
          disabled={!canSubmit || uploading}
          activeOpacity={0.8}
        >
          {uploading ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Text style={styles.submitButtonText}>Submit</Text>
          )}
        </TouchableOpacity>

        {!canSubmit && (
          <Text style={styles.submitHint}>Select 1–{MAX_INVOICE_PHOTOS} items (one PDF)</Text>
        )}
      </ScrollView>

      <Modal visible={tenantModalVisible} transparent animationType="fade">
        <TouchableOpacity
          style={tenantModalStyles.overlay}
          activeOpacity={1}
          onPress={() => setTenantModalVisible(false)}
        >
          <View style={tenantModalStyles.sheet} onStartShouldSetResponder={() => true}>
            <Text style={tenantModalStyles.sheetTitle}>Select store</Text>
            <FlatList
              data={tenants}
              keyExtractor={(t) => t.tenant_id}
              keyboardShouldPersistTaps="handled"
              renderItem={({ item }) => {
                const selectedTenant = item.tenant_id === tenant.tenant_id;
                return (
                  <TouchableOpacity
                    style={[tenantModalStyles.row, selectedTenant && tenantModalStyles.rowSelected]}
                    onPress={() => {
                      setTenant(item);
                      setTenantModalVisible(false);
                    }}
                  >
                    <Text
                      style={[tenantModalStyles.rowText, selectedTenant && tenantModalStyles.rowTextSelected]}
                      numberOfLines={2}
                    >
                      {item.name}
                    </Text>
                    {selectedTenant ? <Text style={tenantModalStyles.check}>✓</Text> : null}
                  </TouchableOpacity>
                );
              }}
            />
          </View>
        </TouchableOpacity>
      </Modal>
    </View>
  );
}

const tenantModalStyles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  sheet: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    maxHeight: 360,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  sheetTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: '#1A1A2E',
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#E5E7EB',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E5E7EB',
  },
  rowSelected: {
    backgroundColor: '#F5F3FF',
  },
  rowText: {
    flex: 1,
    fontSize: 16,
    color: '#374151',
    marginRight: 8,
  },
  rowTextSelected: {
    fontWeight: '600',
    color: '#4F46E5',
  },
  check: {
    fontSize: 16,
    color: '#4F46E5',
    fontWeight: '700',
  },
});

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#F5F7FA',
  },
  container: {
    flex: 1,
    backgroundColor: '#F5F7FA',
  },
  content: {
    padding: SCROLL_HORIZONTAL_PADDING,
    paddingTop: Platform.OS === 'ios' ? 60 : 40,
    paddingBottom: 48,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 20,
  },
  headerTitleBlock: {
    flex: 1,
    marginRight: 12,
  },
  title: {
    fontSize: 24,
    fontWeight: '700',
    color: '#1A1A2E',
  },
  signOutButton: {
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    backgroundColor: '#FFFFFF',
  },
  signOutText: {
    fontSize: 13,
    color: '#6B7280',
  },
  successBanner: {
    backgroundColor: '#ECFDF5',
    borderRadius: 10,
    padding: 14,
    marginBottom: 20,
    borderLeftWidth: 4,
    borderLeftColor: '#10B981',
  },
  successText: {
    fontSize: 15,
    fontWeight: '600',
    color: '#065F46',
  },
  section: {
    marginBottom: 20,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
    color: '#374151',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  imagePicker: {
    borderWidth: 2,
    borderColor: '#E5E7EB',
    borderStyle: 'dashed',
    borderRadius: 12,
    backgroundColor: '#FFFFFF',
    overflow: 'hidden',
    height: 360,
    paddingTop: 10,
    paddingBottom: 12,
    paddingHorizontal: IMAGE_PICKER_PADDING_H,
    position: 'relative',
  },
  imagePickerFilled: {
    borderStyle: 'solid',
    borderColor: '#4F46E5',
  },
  imagePickerWrap: {
    position: 'relative',
  },
  topControlsRow: {
    flexDirection: 'row',
    gap: 12,
  },
  controlPill: {
    minHeight: 30,
    paddingVertical: 5,
    paddingHorizontal: 12,
    borderRadius: 999,
    borderWidth: 1,
    shadowColor: '#111827',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 3,
    elevation: 1,
  },
  selectPill: {
    backgroundColor: '#EEF2FF',
    borderColor: '#C7D2FE',
  },
  selectPillText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#4338CA',
  },
  closePill: {
    backgroundColor: '#FFFFFF',
    borderColor: '#D1D5DB',
  },
  closePillText: {
    fontSize: 18,
    lineHeight: 18,
    fontWeight: '500',
    color: '#374151',
  },
  allPill: {
    backgroundColor: '#EEF2FF',
    borderColor: '#C7D2FE',
  },
  allPillText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#4338CA',
  },
  trashButton: {
    width: 34,
    height: 34,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyPickerTap: {
    flex: 1,
    justifyContent: 'center',
  },
  imagePlaceholder: {
    alignItems: 'center',
    paddingVertical: 32,
  },
  imagePlaceholderIcon: {
    fontSize: 40,
    marginBottom: 10,
  },
  imagePlaceholderText: {
    fontSize: 15,
    fontWeight: '600',
    color: '#374151',
  },
  imagePlaceholderSub: {
    fontSize: 12,
    color: '#9CA3AF',
    marginTop: 4,
    textAlign: 'center',
    paddingHorizontal: 16,
  },
  documentGridOverlayHost: {
    flex: 1,
    width: '100%',
  },
  gridScrollArea: {
    flex: 1,
  },
  gridScrollContentWithFab: {
    paddingBottom: 52,
  },
  addDocumentsOverlayWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 8,
    alignItems: 'center',
  },
  gridRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: GRID_GAP,
  },
  thumbCell: {
    marginBottom: GRID_GAP,
  },
  thumbInner: {
    borderRadius: 8,
    overflow: 'hidden',
    backgroundColor: '#F3F4F6',
    height: 112,
    position: 'relative',
  },
  thumbImage: {
    width: '100%',
    height: '100%',
  },
  pdfThumb: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#EEF2FF',
  },
  pdfThumbText: {
    fontSize: 16,
    fontWeight: '700',
    color: '#4F46E5',
  },
  checkBadge: {
    position: 'absolute',
    right: 6,
    bottom: 6,
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: '#2563EB',
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkBadgeText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '800',
  },
  photoCount: {
    fontSize: 12,
    color: '#6B7280',
    position: 'absolute',
    left: 0,
    right: 0,
    textAlign: 'center',
  },
  metaRow: {
    position: 'relative',
    minHeight: 34,
    justifyContent: 'center',
    marginTop: 8,
    paddingRight: 0,
  },
  metaTrashButton: {
    position: 'absolute',
    right: 0,
    top: 0,
  },
  inputButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#FFFFFF',
    borderWidth: 1.5,
    borderColor: '#E5E7EB',
    borderRadius: 10,
    paddingVertical: 14,
    paddingHorizontal: 16,
  },
  inputButtonFilled: {
    borderColor: '#4F46E5',
  },
  inputButtonText: {
    fontSize: 16,
    color: '#1A1A2E',
    fontWeight: '500',
  },
  inputButtonIcon: {
    fontSize: 18,
  },
  submitButton: {
    backgroundColor: '#4F46E5',
    borderRadius: 12,
    paddingVertical: 16,
    alignItems: 'center',
    marginTop: 12,
    shadowColor: '#4F46E5',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 4,
  },
  submitButtonDisabled: {
    backgroundColor: '#C7D2FE',
    shadowOpacity: 0,
    elevation: 0,
  },
  submitButtonText: {
    fontSize: 17,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  submitHint: {
    textAlign: 'center',
    fontSize: 12,
    color: '#9CA3AF',
    marginTop: 10,
  },
});
