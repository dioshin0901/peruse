'use client';

// app/components/CollectionSidebar.tsx
// Right-click menu (move / colour / rename / add sub-collection / delete)
// and colour labels on collection names.
// CHANGED (visual overhaul): only classNames. Rows, menus and buttons now use
// styles/ui.ts, so this sidebar and PaperList's menu are guaranteed identical.

import React, { useEffect, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Library,
  Palette,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { Collection } from '../types/collection';
import {
  COLLECTION_BG,
  COLLECTION_COLORS,
  COLLECTION_SWATCH,
  isCollectionColor,
} from '../styles/collectionColors';
import {
  flattenCollections,
  getDescendantIds,
} from '../services/collectionTree';
// NEW: shared looks
import {
  barSecondary,
  iconButton,
  input,
  listRow,
  menuDivider,
  menuHeader,
  menuIcon,
  menuItem,
  menuItemDanger,
  popover,
  sectionLabel,
} from '../styles/ui';

// CHUNK 1: PROPS

export interface CollectionSidebarProps {
  collections: Collection[];
  activeCollectionId: string | null;
  onSelectCollection: (id: string | null) => void; // => void means nothing is returned.
  onCreateCollection: (name: string, parentId: string | null) => void;
  onDeleteCollection: (id: string) => void;
  // One callback for rename, move and colour. It has the same shape as
  // updateCollection in hooks/manageCollections.ts, so LibraryWorkspace can pass it straight in.
  // Partial<...> = "any of these fields, all optional"; Pick<...> = "only these fields of Collection".
  onUpdateCollection: (
    id: string,
    updates: Partial<Pick<Collection, 'name' | 'parentId' | 'color'>>
  ) => void;
}

// Where the right-click menu is, and which collection it belongs to.
interface ContextMenuState {
  collection: Collection;
  x: number;
  y: number;
}

const MENU_WIDTH = 224; // matches Tailwind w-56
const MENU_MAX_HEIGHT = 300; // rough height, used to keep the menu on screen

// NEW: how far each tree level is indented, in pixels. One name for the
// number, so the rows, the "new collection" box and the Move-to list agree.
const INDENT = 16;
const ROW_PADDING = 4; // left padding of a top-level row

// CHUNK 2: COMPONENT, STATES, AND HANDLERS

// default lets other files import the function without braces.
export default function CollectionSidebar({
  collections,
  activeCollectionId,
  onSelectCollection,
  onCreateCollection,
  onDeleteCollection,
  onUpdateCollection,
}: CollectionSidebarProps) {
  // Which folders are open: { [id]: true/false }. {} = everything collapsed.
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  // "New collection" form state.
  const [isCreating, setIsCreating] = useState(false);
  const [newParentId, setNewParentId] = useState<string | null>(null);
  const [newName, setNewName] = useState('');

  // Right-click menu. null = closed.
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  // Which page of the menu is showing. The union type allows only these three words.
  const [menuView, setMenuView] = useState<'main' | 'move' | 'color'>('main');

  // Rename state. renamingId = the collection whose name is being edited (null = none).
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');

  // While the menu is open, pressing Escape closes it (same as PaperList).
  useEffect(() => {
    if (!menu) return; // nothing to listen for when closed
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
    };
    window.addEventListener('keydown', onKeyDown);
    // The returned function is React's "clean-up": it runs before the effect
    // runs again or when the component disappears, so listeners don't pile up.
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [menu]);

  // toggleExpand opens/closes a folder's children.
  const toggleExpand = (e: React.MouseEvent, id: string) => {
    e.stopPropagation(); // stops the click also reaching the row (which would select it).
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  // startCreating shows the "new collection" box, either top-level (null) or inside parentId.
  const startCreating = (parentId: string | null) => {
    setNewParentId(parentId);
    setIsCreating(true);
    if (parentId) {
      // open the parent so the new box is visible
      setExpandedIds((prev) => ({ ...prev, [parentId]: true }));
    }
  };

  // cancelCreating resets creation states.
  const cancelCreating = () => {
    setIsCreating(false);
    setNewName('');
    setNewParentId(null);
  };

  // handleSubmit runs when the "new collection" box is submitted (Enter).
  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault(); // browsers reload the page on form submit by default
    const name = newName.trim();
    if (!name) return;
    onCreateCollection(name, newParentId);
    cancelCreating();
  };

  // ---------- context menu handlers ----------

  // Runs on right-click of a row.
  const openMenu = (e: React.MouseEvent, collection: Collection) => {
    e.preventDefault(); // stops the browser's own right-click menu
    setMenuView('main');
    setMenu({
      collection,
      // Math.min keeps the menu from spilling off the right/bottom edge;
      // Math.max keeps it from going past the left/top edge.
      x: Math.max(0, Math.min(e.clientX, window.innerWidth - MENU_WIDTH)),
      y: Math.max(0, Math.min(e.clientY, window.innerHeight - MENU_MAX_HEIGHT)),
    });
  };

  // Move the menu's collection under a new parent (null = top level).
  const handleMove = (parentId: string | null) => {
    if (!menu) return;
    onUpdateCollection(menu.collection.id, { parentId });
    // open the new parent so you can see where the folder went
    if (parentId) setExpandedIds((prev) => ({ ...prev, [parentId]: true }));
    setMenu(null);
  };

  // Set or clear (undefined) the colour label.
  const handleColor = (color: string | undefined) => {
    if (!menu) return;
    onUpdateCollection(menu.collection.id, { color });
    setMenu(null);
  };

  // Swap the name for a text box, pre-filled with the current name.
  const startRenaming = (collection: Collection) => {
    setMenu(null);
    setRenamingId(collection.id);
    setRenameValue(collection.name);
  };

  const cancelRenaming = () => {
    setRenamingId(null);
    setRenameValue('');
  };

  const handleRenameSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const name = renameValue.trim();
    // Only save if there is a name and it actually changed.
    const current = collections.find((c) => c.id === renamingId);
    if (renamingId && name && name !== current?.name) {
      onUpdateCollection(renamingId, { name });
    }
    cancelRenaming();
  };

  const handleAddSubcollection = () => {
    if (!menu) return;
    const parentId = menu.collection.id;
    setMenu(null);
    startCreating(parentId);
  };

  // Shared by the menu item and the trash-can button.
  const confirmDelete = (collection: Collection) => {
    if (window.confirm(`Delete "${collection.name}"?`)) {
      onDeleteCollection(collection.id);
    }
  };

  const handleDeleteFromMenu = () => {
    if (!menu) return;
    const collection = menu.collection;
    setMenu(null); // close first, so the menu isn't left behind the confirm box
    confirmDelete(collection);
  };

  // CHUNK 3: THE TREE RENDERER
  const renderTree = (parentId: string | null, depth: number) => {
    const children = collections.filter(
      (c) => (c.parentId ?? null) === parentId
    );
    if (children.length === 0) return null;

    return (
      // space-y-px = a 1px gap between rows, so two highlighted rows don't merge.
      <ul className="space-y-px">
        {children.map((folder) => {
          const isActive = activeCollectionId === folder.id;
          const isExpanded = !!expandedIds[folder.id];
          const hasChildren = collections.some((c) => c.parentId === folder.id);
          const isRenaming = renamingId === folder.id;
          // The pill classes, or '' if the collection has no (valid) colour.
          const colorClass = isCollectionColor(folder.color)
            ? `${COLLECTION_BG[folder.color]} px-1.5`
            : '';
          // NEW: the folder icon turns green on the selected row, like its text.
          const folderIconClass = `h-4 w-4 shrink-0 ${
            isActive ? 'text-accent-700' : 'text-neutral-500'
          }`;

          return (
            <li key={folder.id}>
              <div
                onClick={() => onSelectCollection(folder.id)}
                onContextMenu={(e) => openMenu(e, folder)} // right-click
                style={{ paddingLeft: depth * INDENT + ROW_PADDING }}
                // CHANGED: listRow() gives every row the same h-8 height,
                // rounded-md corners and green "selected" tint.
                className={listRow(isActive)}
              >
                <button
                  type="button"
                  onClick={(e) => toggleExpand(e, folder.id)}
                  // iconButton('sm') = the 24px square used for every small icon button.
                  className={`${iconButton('sm')} ${hasChildren ? 'visible' : 'invisible'}`}
                >
                  <ChevronRight
                    className={`h-3.5 w-3.5 transition-transform ${
                      isExpanded ? 'rotate-90' : ''
                    }`}
                  />
                </button>

                {isExpanded ? (
                  <FolderOpen className={folderIconClass} />
                ) : (
                  <Folder className={folderIconClass} />
                )}

                {isRenaming ? (
                  // Rename box in place of the name.
                  <form
                    onSubmit={handleRenameSubmit}
                    onClick={(e) => e.stopPropagation()} // clicking the box shouldn't select the row
                    className="min-w-0 flex-1"
                  >
                    <input
                      type="text"
                      autoFocus
                      value={renameValue}
                      onChange={(e) => setRenameValue(e.target.value)}
                      onFocus={(e) => e.target.select()} // highlight the old name so typing replaces it
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') cancelRenaming();
                      }}
                      onBlur={cancelRenaming}
                      // h-7 (not the usual h-8) so the box fits inside the h-8 row.
                      className={`${input} !h-7 px-1.5`}
                    />
                  </form>
                ) : (
                  // The outer span fills the row (flex-1) so the buttons stay on
                  // the right; the inner span is only as wide as the text, so the
                  // colour pill wraps the name and not the whole row.
                  // min-w-0 lets a flex child shrink below its text width, so truncate can work.
                  <span className="min-w-0 flex-1">
                    <span
                      className={`inline-block max-w-full truncate rounded align-middle leading-5 ${colorClass}`}
                    >
                      {folder.name}
                    </span>
                  </span>
                )}

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    startCreating(folder.id);
                  }}
                  className={`${iconButton('sm')} opacity-0 group-hover:opacity-100`}
                  title="New sub-collection"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    confirmDelete(folder);
                  }}
                  className={`${iconButton('sm')} opacity-0 hover:!text-red-700 group-hover:opacity-100`}
                  title="Delete collection"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>

              {isCreating &&
                newParentId === folder.id &&
                renderCreateForm(depth + 1)}

              {isExpanded && renderTree(folder.id, depth + 1)}
            </li>
          );
        })}
      </ul>
    );
  };

  // The "new collection" box, drawn at any depth of the tree.
  const renderCreateForm = (depth: number) => (
    <form
      onSubmit={handleSubmit}
      // + 30: starts the box where that level's folder icons start (past the chevron).
      style={{ paddingLeft: depth * INDENT + ROW_PADDING + 30 }}
      className="py-1 pr-1"
    >
      <input
        type="text"
        autoFocus
        placeholder="Collection name…"
        value={newName}
        onChange={(e) => setNewName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') cancelCreating();
        }}
        onBlur={cancelCreating}
        className={input}
      />
    </form>
  );

  // THE CONTEXT MENU
  // Kept as its own function so the return() below stays readable.
  const renderMenu = () => {
    if (!menu) return null;
    const target = menu.collection;

    if (menuView === 'move') {
      // A folder can't go inside itself or inside one of its own sub-folders.
      const blocked = new Set([
        target.id,
        ...getDescendantIds(collections, target.id),
      ]);
      const destinations = flattenCollections(collections).filter(
        ({ collection }) => !blocked.has(collection.id)
      );
      const currentParent = target.parentId ?? null;

      return (
        <>
          <button
            type="button"
            onClick={() => setMenuView('main')}
            className={menuHeader}
          >
            <ChevronLeft className="h-4 w-4" />
            Move to
          </button>

          <div className="max-h-64 overflow-y-auto">
            <button
              type="button"
              disabled={currentParent === null}
              onClick={() => handleMove(null)}
              className={menuItem}
            >
              <Library className={menuIcon} />
              <span className="flex-1">All Papers</span>
              {currentParent === null && <Check className="h-3.5 w-3.5 text-accent-700" />}
            </button>

            {destinations.map(({ collection, depth }) => {
              const isCurrent = currentParent === collection.id;
              return (
                <button
                  key={collection.id}
                  type="button"
                  disabled={isCurrent}
                  onClick={() => handleMove(collection.id)}
                  style={{ paddingLeft: depth * INDENT + 12 }}
                  className={menuItem}
                >
                  <Folder className={menuIcon} />
                  <span className="flex-1 truncate">{collection.name}</span>
                  {isCurrent && <Check className="h-3.5 w-3.5 text-accent-700" />}
                </button>
              );
            })}
          </div>
        </>
      );
    }

    if (menuView === 'color') {
      return (
        <>
          <button
            type="button"
            onClick={() => setMenuView('main')}
            className={menuHeader}
          >
            <ChevronLeft className="h-4 w-4" />
            Colour
          </button>

          {COLLECTION_COLORS.map((color) => (
            <button
              key={color}
              type="button"
              onClick={() => handleColor(color)}
              className={menuItem}
            >
              {/* h-3 w-3 inside a h-4 w-4 box: the swatch takes the same
                  space as an icon, so the labels line up with other menus. */}
              <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                <span className={`h-3 w-3 rounded-full ${COLLECTION_SWATCH[color]}`} />
              </span>
              {/* capitalise the first letter: 'red' → 'Red' */}
              <span className="flex-1">
                {color[0].toUpperCase() + color.slice(1)}
              </span>
              {target.color === color && <Check className="h-3.5 w-3.5 text-accent-700" />}
            </button>
          ))}

          <div className={menuDivider} />
          <button
            type="button"
            onClick={() => handleColor(undefined)}
            className={menuItem}
          >
            <X className={menuIcon} />
            <span className="flex-1">No colour</span>
            {!isCollectionColor(target.color) && (
              <Check className="h-3.5 w-3.5 text-accent-700" />
            )}
          </button>
        </>
      );
    }

    // menuView === 'main'
    return (
      <>
        <button type="button" onClick={() => setMenuView('move')} className={menuItem}>
          <FolderInput className={menuIcon} />
          Move to…
        </button>
        <button type="button" onClick={() => setMenuView('color')} className={menuItem}>
          <Palette className={menuIcon} />
          Colour…
        </button>
        <button type="button" onClick={() => startRenaming(target)} className={menuItem}>
          <Pencil className={menuIcon} />
          Rename
        </button>
        <button type="button" onClick={handleAddSubcollection} className={menuItem}>
          <FolderPlus className={menuIcon} />
          New sub-collection
        </button>
        {/* NEW: a divider keeps the destructive action apart from the others. */}
        <div className={menuDivider} />
        <button type="button" onClick={handleDeleteFromMenu} className={menuItemDanger}>
          <Trash2 className="h-4 w-4" />
          Delete
        </button>
      </>
    );
  };

  // CHUNK 4: THE SIDEBAR LAYOUT
  return (
    // CHANGED: a neutral-50 background sets the sidebar apart from the white list,
    // so no heavy border is needed to show where one ends.
    <aside className="flex h-full w-64 shrink-0 select-none flex-col border-r border-neutral-200 bg-neutral-50">
      {/* CHANGED: barSecondary (h-10), the same height as the List/Graph bar
          next to it, so their bottom borders form one straight line. */}
      <div className={`${barSecondary} justify-between !px-3`}>
        <span className={sectionLabel}>Library</span>
        <button
          type="button"
          onClick={() => startCreating(null)}
          className={iconButton('sm')}
          title="New collection"
        >
          <Plus className="h-4 w-4" />
        </button>
      </div>

      {/* p-2: an even gap around the list, so rows don't touch the edges. */}
      <div className="flex-1 space-y-px overflow-y-auto p-2">
        <button
          type="button"
          onClick={() => onSelectCollection(null)}
          // Same listRow as the folders. pl-[34px] = 4px row padding + the 24px
          // chevron button + the 6px gap, so this icon lines up with the folder icons.
          className={`${listRow(activeCollectionId === null)} w-full pl-[34px]`}
        >
          <Library
            className={`h-4 w-4 shrink-0 ${
              activeCollectionId === null ? 'text-accent-700' : 'text-neutral-500'
            }`}
          />
          <span>All Papers</span>
        </button>

        {isCreating && newParentId === null && renderCreateForm(0)}

        {collections.length > 0 ? (
          renderTree(null, 0)
        ) : (
          <p className="px-3 py-3 text-xs text-neutral-500">No collections yet</p>
        )}
      </div>

      {/* CONTEXT MENU (same structure and classes as PaperList's) */}
      {menu && (
        <>
          {/* Invisible full-screen layer: any click outside the menu lands here and closes it. */}
          <div
            className="fixed inset-0 z-40"
            onClick={() => setMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu(null);
            }}
          />
          <div
            style={{ left: menu.x, top: menu.y }}
            className={`${popover} fixed z-50 w-56 py-1`}
          >
            {renderMenu()}
          </div>
        </>
      )}
    </aside>
  );
}
