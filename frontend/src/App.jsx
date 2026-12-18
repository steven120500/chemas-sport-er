import { Toaster } from 'react-hot-toast';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { BrowserRouter as Router, Routes, Route, useNavigate, useParams, Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { io } from 'socket.io-client';
import { getToken } from './authFetch';

import Header from './components/Header';
import FilterBar from './components/FilterBar';
import ProductCard from './components/ProductCard';
import ProductScreen from './components/ProductScreen'; 
import AddProductModal from './components/AddProductModal';
import LoginModal from './components/LoginModal';
import RegisterUserModal from './components/RegisterUserModal';
import Footer from './components/Footer';
import FloatingWhatsapp from './components/FloatingWhatsapp';
import NoEncontradasBurbuja, { EVENTO_EMPAQUE } from './components/NoEncontradasBurbuja';
import LoadingOverlay from './components/LoadingOverlay';
import tallaPorTipo from './utils/tallaPorTipo';
import { FaPlus, FaChevronLeft, FaChevronRight } from 'react-icons/fa';
import { ToastContainer, toast } from 'react-toastify';
import 'react-toastify/dist/ReactToastify.css';
import './index.css';
import TopBanner from './components/TopBanner';
import UserListModal from './components/UserListModal';
import HistoryPage from './components/HistoryPage'; 
import Medidas from './components/Medidas';
import Cantidad from './components/Cantidad';
import Bienvenido from './components/Bienvenido';
import WorldCupIntro from './components/WorldCupIntro';
import ComisionesPage from './components/ComisionesPage';
import GuiasPage from './components/GuiasPage';
import TiendaPage from './components/TiendaPage';
import PedidosPage from './components/PedidosPage'; // 🧾 Panel de pedidos (/admin)
import CartDrawer from './components/CartDrawer'; // 🛒 Carrito
import CheckoutPage from './components/CheckoutPage'; // 💳 Checkout (Tilopay / WhatsApp)
import UbicacionPage from './components/UbicacionPage'; // 📍 Cómo llegar a la tienda
import ComoLlegarHome from './components/ComoLlegarHome'; // 📍 franja de la portada
import PagoResultado from './components/PagoResultado'; // 💳 Vuelta desde Tilopay
import VentasWebPage from './components/VentasWebPage'; // 👑 Ventas de la tienda online (súper admin)
import SinpesPage from './components/SinpesPage'; // 💸 Validación de SINPEs (correos BCR de Outlook)
import EmpaquePage from './components/EmpaquePage'; // 📦 Empaque: pedidos por alistar
import { CartProvider } from './cart/CartContext';
import { EVENTO_APARTADAS } from './cart/useCart';

const API_BASE = "https://chemas-sport-er-backend.onrender.com";

// 🎯 FUNCIÓN DE PÁGINAS 100% GARANTIZADA
function buildPages(page, pages) {
  const pageNumbers = [];
  for (let i = 1; i <= pages; i++) {
    if (
      i === 1 ||
      i === pages ||
      (i >= page - 2 && i <= page + 2)
    ) {
      pageNumbers.push(i);
    }
  }
  return pageNumbers;
}

const getPid = (p) => String(p?._id ?? p?.id ?? '');

// 🏷️ filterType admite varios tipos separados por coma (ej. "Player,Fan,Temp 26-27").
// Categorías reales (Player, Fan, Retro…) se combinan con O entre sí; las etiquetas especiales
// (Ofertas, Populares, Mundial 2026, Temp 26-27) se combinan con Y: "Player + Temp 26-27" = Player DE la 26-27.
// "Nuevo" no filtra: solo ordena por más reciente.
const parseTypes = (ft = '') =>
  String(ft || '').split(',').map((t) => t.trim()).filter((t) => t && t !== 'Todos');

const ETIQUETAS_ESPECIALES = new Set(['Ofertas', 'Populares', 'Mundial 2026', 'Temp 26-27', 'Temporada 26-27']);

/** (categoría1 O categoría2 …) Y etiqueta1 Y etiqueta2 … */
const matchesTypes = (product, tipos) => {
  const categorias = tipos.filter((t) => !ETIQUETAS_ESPECIALES.has(t));
  const etiquetas = tipos.filter((t) => ETIQUETAS_ESPECIALES.has(t));
  if (categorias.length && !categorias.some((t) => matchesType(product, t))) return false;
  return etiquetas.every((t) => matchesType(product, t));
};

const matchesType = (product, t) => {
  if (t === 'Ofertas') return Number(product.discountPrice) > 0 && Number(product.discountPrice) < Number(product.price);
  if (t === 'Populares') return product.isPopular === true;
  if (t === 'Mundial 2026') return product.isMundial2026 === true;
  if (t === 'Temp 26-27' || t === 'Temporada 26-27') {
    return product.isTemporada2627 === true || /26-27/i.test(String(product.type || ''));
  }
  if (t === 'Balon' || t === 'Balón' || t === 'Balones') return product.type === 'Balón' || product.type === 'Balones';
  return product.type === t;
};

// 🏪 El perfil "tienda" también puede editar productos (igual que el backend en rolesEfectivos)
const conPermisosTienda = (u) => {
  if (!u || u.isSuperUser) return u;
  const roles = Array.isArray(u.roles) ? u.roles : [];
  const nombre = String(u.username || u.name || "").toLowerCase();
  const esTienda = roles.includes("tienda") || nombre.includes("tienda") || u.role === "tienda" || u.rol === "tienda";
  return esTienda && !roles.includes("edit") ? { ...u, roles: [...roles, "edit"] } : u;
};

function ProductDetailWrapper({ products, loadingProducts, onClose, onUpdate, user, storeView, canEdit, canDelete }) {
  const { id } = useParams();
  const [localProduct, setLocalProduct] = useState(null);
  const [isFetchingId, setIsFetchingId] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' });

    const found = products.find(p => getPid(p) === id);
    if (found) {
      setLocalProduct(found);
      setIsFetchingId(false);
    } else {
      fetch(`${API_BASE}/api/products/${id}`)
        .then(res => {
          if (!res.ok) throw new Error("No encontrado");
          return res.json();
        })
        .then(data => {
          setLocalProduct(data);
          setIsFetchingId(false);
        })
        .catch(() => {
          setError(true);
          setIsFetchingId(false);
        });
    }
  }, [id, products]);

  if (loadingProducts || isFetchingId) return (
    <div className="min-h-screen flex items-center justify-center bg-white">
      <div className="w-10 h-10 border-4 border-gray-200 border-t-black rounded-full animate-spin"></div>
    </div>
  );

  if (error || (!isFetchingId && !localProduct)) return <Navigate to="/" replace />;

  return (
    <ProductScreen
      key={getPid(localProduct)} // 👈 solo el id: con updatedAt, cada venta de otro remontaba la pantalla y cerraba el editor/modal abierto
      product={localProduct}
      onClose={onClose}
      onUpdate={onUpdate}
      canEdit={canEdit}
      canDelete={canDelete}
      user={user}
      storeView={storeView}
    />
  );
}

function MainApp() {
  // 🔥 1. IMPORTAMOS PARÁMETROS DE LA URL
  const [searchParams, setSearchParams] = useSearchParams();

  // 🔥 2. SI HAY UN LINK DIRECTO, SALTAMOS LA ANIMACIÓN DE INICIO
  const hasLinkFilters = !!(searchParams.get('q') || searchParams.get('type') || searchParams.get('sizes'));
  // La intro solo se muestra en la portada: no bloquea enlaces directos a productos ni páginas admin
  const [showIntro, setShowIntro] = useState(!hasLinkFilters && window.location.pathname === '/');

  useEffect(() => {
    if (showIntro) {
      // Respaldo por si la intro falla (la intro dura ~4.9s y se cierra sola)
      const fallbackTimer = setTimeout(() => {
        setShowIntro(false);
      }, 8000);
      return () => clearTimeout(fallbackTimer);
    }
  }, [showIntro]);

  const [products, setProducts] = useState([]);
  const [allProductsForCounts, setAllProductsForCounts] = useState([]);
  const [loading, setLoading] = useState(true);

  const [savedScroll, setSavedScroll] = useState(0);

  // 🔥 3. INICIALIZAMOS LOS ESTADOS LEYENDO LA URL
  const [searchTerm, setSearchTerm] = useState(searchParams.get('q') || '');
  const [filterType, setFilterType] = useState(searchParams.get('type') || '');
  const [filterSizes, setFilterSizes] = useState(
    searchParams.get('sizes') ? searchParams.get('sizes').split(',') : []
  );

  const updateURLParams = (q, type, sizes) => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (type) params.set('type', type);
    if (sizes && sizes.length > 0) params.set('sizes', sizes.join(','));
    setSearchParams(params, { replace: true });
  };

  const [storeView, setStoreView] = useState('todos');
  const [soloOcultos, setSoloOcultos] = useState(false);
  const [soloAgotados, setSoloAgotados] = useState(false); // 🚫 Solo super admin: camisetas sin stock en ninguna ubicación

  const [showAddModal, setShowAddModal] = useState(false);
  const [showLogin, setShowLogin] = useState(false);
  const [showRegisterUserModal, setShowRegisterUserModal] = useState(false);
  const [showUserListModal, setShowUserListModal] = useState(false);
  const [showMedidas, setShowMedidas] = useState(false);

  const [page, setPage] = useState(1);
  // 👈 Filas completas: 21 con 3 columnas (celular/tablet, < 1024px), 20 con 4 y 5 columnas (desktop)
  const MQ_DESKTOP = '(min-width: 1024px)';
  const limiteSegunAncho = () =>
    typeof window !== 'undefined' && window.matchMedia(MQ_DESKTOP).matches ? 20 : 21;
  const [limit, setLimit] = useState(limiteSegunAncho);
  useEffect(() => {
    const mq = window.matchMedia(MQ_DESKTOP);
    const alCambiar = () => {
      setLimit(limiteSegunAncho());
      setPage(1);
    };
    mq.addEventListener('change', alCambiar);
    return () => mq.removeEventListener('change', alCambiar);
  }, []);
  const [total, setTotal] = useState(0);

  const navigate = useNavigate();
  const location = useLocation();

  const abortControllerRef = useRef(null);
  const pageTopRef = useRef(null);

  const anyModalOpen =
    showAddModal ||
    showLogin ||
    showRegisterUserModal ||
    showUserListModal ||
    showMedidas;

  const [user, setUser] = useState(() => {
    try {
      const storedUser = localStorage.getItem('user');
      const parsed = storedUser ? JSON.parse(storedUser) : null;
      // Sesiones guardadas antes de la actualización de seguridad no tienen token: hay que volver a entrar
      if (parsed && !parsed.token) {
        localStorage.removeItem('user');
        setTimeout(() => toast.info('Por seguridad, iniciá sesión de nuevo.'), 800);
        return null;
      }
      return conPermisosTienda(parsed); // 👈 sesiones ya abiertas del perfil tienda
    } catch {
      return null;
    }
  });

  // Token vencido o usuario eliminado: el backend responde 401 y cerramos la sesión
  useEffect(() => {
    const onExpired = () => {
      setUser((prev) => {
        if (prev) toast.info('Tu sesión venció. Iniciá sesión de nuevo.');
        return null;
      });
      localStorage.removeItem('user');
    };
    window.addEventListener('auth:expired', onExpired);
    return () => window.removeEventListener('auth:expired', onExpired);
  }, []);

  const isSuperUser = user?.isSuperUser || false;

  // 🔥 IDENTIFICAR SI ES EL USUARIO "TIENDA" PARA PERMITIRLE VER HISTORIAL Y DEMÁS SECCIONES 🔥
  const usernameLower = String(user?.username || user?.name || user?.firstName || "").trim().toLowerCase();
  const esSoloUsuarioTienda = !isSuperUser && (
    usernameLower === "tienda" || 
    usernameLower.includes("tienda") || 
    user?.role === "tienda" || 
    user?.rol === "tienda" ||
    user?.roles?.includes("tienda")
  );

  // 💸 Usuario "solo SINPEs": únicamente ve la Validación de SINPEs (el backend también lo limita)
  const soloSinpes = !isSuperUser && Boolean(user?.roles?.includes('solo_sinpes'));
  const soloSinpesFuera = (el) => (soloSinpes ? <Navigate to="/sinpes" replace /> : el);

  const canSeeHistory = isSuperUser || esSoloUsuarioTienda || user?.roles?.includes('history');
  const canAdd = user?.isSuperUser || user?.roles?.includes('add');
  const canEdit = user?.isSuperUser || user?.roles?.includes('edit');
  const canDelete = user?.isSuperUser || user?.roles?.includes('delete');
  // 📦 Vista de inventario (Todas / Tienda / Bodega 1 / Bodega 2): cualquier usuario con alguna función
  const puedeVerInventario = !soloSinpes && (isSuperUser || esSoloUsuarioTienda || (Array.isArray(user?.roles) && user.roles.length > 0));

  const handleLogout = () => {
    setUser(null);
    localStorage.removeItem('user');
    toast.success('Sesión cerrada correctamente');
  };

  const fetchProducts = async (opts = {}) => {
    const p = opts.page ?? page;
    const q = (opts.q ?? searchTerm).trim();
    const tp = (opts.type ?? filterType).trim();

    const isAdmin =
      user?.isSuperUser ||
      user?.roles?.includes("edit") ||
      user?.roles?.includes("add") ||
      user?.roles?.includes("delete");

    setLoading(true);

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    abortControllerRef.current = new AbortController();
    const { signal } = abortControllerRef.current;

    try {
      const params = new URLSearchParams({
        page: String(p),
        limit: String(limit),
        ...(q ? { q } : {}),
        ...(filterSizes.length ? { sizes: filterSizes.join(',') } : {}),
        ...(puedeVerInventario && storeView !== 'todos' ? { storeView } : {})
      });

      // Al backend solo se le manda el tipo si hay uno; con varios, el filtrado fino
      // lo hace allMatchingProducts sobre el catálogo completo.
      const tps = parseTypes(tp);
      const restrictive = tps.filter((t) => t !== 'Nuevo');
      if (tps.includes('Nuevo')) params.append('sort', 'desc');
      if (restrictive.length === 1) params.append('type', restrictive[0]);

      const res = await fetch(`${API_BASE}/api/products?${params.toString()}`, {
        headers: { "x-admin": isAdmin ? "true" : "false" },
        signal
      });

      if (!res.ok) throw new Error('HTTP ' + res.status);
      const json = await res.json();

      setProducts(json.items);
      setTotal(json.total);
    } catch (err) {
      if (err.name === 'AbortError') {
        return;
      }
      setProducts([]);
      setTotal(0);
    } finally {
      if (!signal.aborted) {
        setLoading(false);
      }
    }
  };

  const fetchAllForCounts = async () => {
    try {
      const isAdmin =
        user?.isSuperUser ||
        user?.roles?.includes("edit") ||
        user?.roles?.includes("add") ||
        user?.roles?.includes("delete");

      const pageSize = 100; // El backend permite máximo 100 por página
      const pedir = async (pageN) => {
        const params = new URLSearchParams({
          page: String(pageN),
          limit: String(pageSize),
          t: Date.now().toString(),
        });
        const res = await fetch(`${API_BASE}/api/products?${params.toString()}`, {
          headers: { "x-admin": isAdmin ? "true" : "false" },
          cache: 'no-store',
        });
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      };
      // ⚡ La 1ra dice cuántas hay; las demás se piden todas a la vez (antes una detrás de otra)
      const primera = await pedir(1);
      const acc = Array.isArray(primera?.items) ? [...primera.items] : [];
      const paginas = primera?.total ? Math.min(40, Math.ceil(primera.total / pageSize)) : 1;
      const resto = await Promise.all(Array.from({ length: Math.max(0, paginas - 1) }, (_, i) => pedir(i + 2)));
      resto.forEach((json) => acc.push(...(Array.isArray(json?.items) ? json.items : [])));
      // por si entró/salió un producto mientras tanto: sin repetidos
      const vistos = new Set();
      setAllProductsForCounts(acc.filter((p) => { const id = getPid(p); if (vistos.has(id)) return false; vistos.add(id); return true; }));
    } catch {
      setAllProductsForCounts([]);
    }
  };

  useEffect(() => {
    const socket = io(API_BASE, {
      transports: ['websocket', 'polling'],
      auth: { token: getToken() }, // con token recibe los datos completos; sin token, la versión pública
    });

    socket.on('productoActualizado', (updatedProd) => {
      if (!updatedProd) return;
      const pid = getPid(updatedProd);

      setProducts((prev) =>
        prev.map((p) => (getPid(p) === pid ? { ...p, ...updatedProd } : p))
      );

      setAllProductsForCounts((prev) =>
        prev.map((p) => (getPid(p) === pid ? { ...p, ...updatedProd } : p))
      );
    });

    // ⚠️ Empaques (solo sala admins): la burbuja "No se encontraron" se refresca sola
    const avisarEmpaque = () => window.dispatchEvent(new Event(EVENTO_EMPAQUE));
    socket.on('empaqueActualizado', avisarEmpaque);
    socket.on('empaqueEliminado', avisarEmpaque);

    // ⏳ Camisetas apartadas en carritos: se reenvía al carrito (CartContext) para restarlas del stock visible
    socket.on('apartadasActualizadas', (data) => {
      window.dispatchEvent(new CustomEvent(EVENTO_APARTADAS, { detail: data }));
    });

    return () => {
      socket.disconnect();
    };
  }, []);

  useEffect(() => {
    if (location.pathname === '/') {
      fetchProducts({ page, q: searchTerm, type: filterType });
      fetchAllForCounts();
    }
  }, [location.pathname, user]);

  // 🔥 4. ACTUALIZA LA BÚSQUEDA Y PIDE LOS DATOS
  useEffect(() => {
    if (location.pathname === '/') {
      updateURLParams(searchTerm, filterType, filterSizes);
    }
    
    fetchProducts({ page, q: searchTerm, type: filterType });
  }, [page, searchTerm, filterType, filterSizes, storeView, puedeVerInventario, limit]);

  // 🔥 5. SCROLL AL INICIO DEL CATÁLOGO
  // Calcula el destino con la altura real del header sticky (cambia entre celular/desktop y al hacer scroll).
  const scrollToGrid = (behavior = 'smooth') => {
    if (!pageTopRef.current) return;
    const header = document.querySelector('.hd');
    const headerH = header ? header.getBoundingClientRect().height : 0;
    const top = pageTopRef.current.getBoundingClientRect().top + window.scrollY - headerH - 12;
    window.scrollTo({ top: Math.max(0, top), behavior });
  };

  // Cambio de página: sube al inicio de la grilla (no se queda abajo donde estaba la paginación).
  // Al terminar de cargar se corrige la posición por si la altura cambió mientras llegaban los productos.
  const pendingGridScrollRef = useRef(false);
  const goToPage = (n) => {
    if (n === page) return;
    pendingGridScrollRef.current = true;
    setPage(n);
    scrollToGrid('smooth');
  };

  useEffect(() => {
    if (loading || !pendingGridScrollRef.current) return;
    pendingGridScrollRef.current = false;
    requestAnimationFrame(() => {
      if (!pageTopRef.current) return;
      const header = document.querySelector('.hd');
      const headerH = header ? header.getBoundingClientRect().height : 0;
      const off = pageTopRef.current.getBoundingClientRect().top - headerH - 12;
      if (Math.abs(off) > 40) scrollToGrid('auto');
    });
  }, [loading, page]);

  // Cambio de filtros/búsqueda: va a la grilla; sin filtros vuelve arriba del todo
  useEffect(() => {
    const hasFilters = searchTerm !== '' || filterType !== '' || filterSizes.length > 0 || soloOcultos || soloAgotados;

    setTimeout(() => {
      if (hasFilters) scrollToGrid('smooth');
      else if (page === 1) window.scrollTo({ top: 0, behavior: 'smooth' });
    }, 50);
  }, [searchTerm, filterType, filterSizes, soloOcultos, soloAgotados]);

  const refreshCounts = () => {
    setTimeout(() => fetchAllForCounts(), 600);
  };

  const handleProductUpdate = (updatedProduct, deletedId = null) => {
    if (deletedId) {
      setProducts((prev) => prev.filter((p) => getPid(p) !== String(deletedId)));
      setAllProductsForCounts((prev) => prev.filter((p) => getPid(p) !== String(deletedId)));
      navigate('/');
      setTimeout(() => window.scrollTo({ top: savedScroll, behavior: 'instant' }), 10);
      toast.success('Producto eliminado correctamente');
      refreshCounts();
      return;
    }

    setProducts((prev) =>
      prev.map((p) =>
        getPid(p) === getPid(updatedProduct) ? { ...p, ...updatedProduct } : p
      )
    );
    setAllProductsForCounts((prev) =>
      prev.map((p) =>
        getPid(p) === getPid(updatedProduct) ? { ...p, ...updatedProduct } : p
      )
    );
    refreshCounts();
  };

  const handleProductClose = () => {
    navigate('/');
    setTimeout(() => window.scrollTo({ top: savedScroll, behavior: 'instant' }), 10);
  };

  const handleProductClick = (product) => {
    setSavedScroll(window.scrollY);
    navigate(`/producto/${getPid(product)}`);
  };

  const handleLoginClick = () => setShowLogin(true);

  const handleRegisterClick = () =>
    setTimeout(() => setShowRegisterUserModal(true), 100);

  const removeAccents = (str = '') => {
    return String(str).normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  };

  // 🔥 VERIFICADOR EXACTO DE TALLAS Y TIENDAS (SIN DEJAR HUECOS EN LAS PÁGINAS)
  const checkProductStockAndSizes = (product) => {
    const tObj = product.tienda || {};
    const sObj = product.stock || {};
    const bObj = product.bodega || {};

    const getQtyInStore = (obj, size) => Number(obj?.[size] ?? 0);
    const hasAnySizeInObj = (obj) => Object.values(obj || {}).some((v) => Number(v) > 0);

    const activeStore = puedeVerInventario ? storeView : 'todos';

    // Si el usuario seleccionó tallas en el filtro (ej. ['M'])
    if (filterSizes.length > 0) {
      return filterSizes.some((sz) => {
        const sizeKey = String(sz).trim();
        if (activeStore === 'tienda') return getQtyInStore(tObj, sizeKey) > 0;
        if (activeStore === 'bodega1' || activeStore === 'tienda1') return getQtyInStore(sObj, sizeKey) > 0;
        if (activeStore === 'bodega2' || activeStore === 'tienda2') return getQtyInStore(bObj, sizeKey) > 0;
        return (
          getQtyInStore(tObj, sizeKey) > 0 ||
          getQtyInStore(sObj, sizeKey) > 0 ||
          getQtyInStore(bObj, sizeKey) > 0
        );
      });
    }

    // Si no seleccionó talla pero el SuperAdmin está filtrando por una vista de inventario específica
    if (activeStore === 'tienda') return hasAnySizeInObj(tObj);
    if (activeStore === 'bodega1' || activeStore === 'tienda1') return hasAnySizeInObj(sObj);
    if (activeStore === 'bodega2' || activeStore === 'tienda2') return hasAnySizeInObj(bObj);

    return true;
  };

  // 🔥 FILTRADO GLOBAL SOBRE TODO EL CATÁLOGO PARA QUE NUNCA DEJE PÁGINAS CON HUECOS (10 y 10)
  // Y PARA QUE BUSCAR "real madrid player" BUSQUE EN NOMBRE + CATEGORÍA A LA VEZ
  const usingFullCatalog = allProductsForCounts.length > 0;

  const activeTypes = useMemo(() => parseTypes(filterType), [filterType]);

  const allMatchingProducts = useMemo(() => {
    const sourceList = usingFullCatalog ? allProductsForCounts : products;
    const searchWords = removeAccents(searchTerm.toLowerCase())
      .split(/\s+/)
      .filter(Boolean);

    const filtered = sourceList.filter((product) => {
      if (soloOcultos) {
        if (!product.hidden) return false;
      } else {
        if (!canEdit && product.hidden === true) return false;
      }

      const totalStockGlobal = Object.values(product.tienda || {}).reduce((a, b) => a + Number(b || 0), 0) +
                               Object.values(product.stock || {}).reduce((a, b) => a + Number(b || 0), 0) +
                               Object.values(product.bodega || {}).reduce((a, b) => a + Number(b || 0), 0);

      // 🔥 Ocultar productos agotados a los usuarios clientes
      if (!canEdit && totalStockGlobal <= 0) return false;

      // 🚫 "Agotados" (super admin): solo los que no tienen nada en tienda, bodega1 ni bodega2
      const verAgotados = soloAgotados && isSuperUser;
      if (verAgotados && totalStockGlobal > 0) return false;

      // Buscar cada palabra escrita tanto en el nombre como en el tipo (ej: "real madrid player")
      if (searchWords.length > 0) {
        const fullSearchableText = removeAccents(
          `${product.name || ''} ${product.type || ''}`.toLowerCase()
        );
        const matchesAllWords = searchWords.every((word) =>
          fullSearchableText.includes(word)
        );
        if (!matchesAllWords) return false;
      }

      // Validar tallas y ubicación
      if (!verAgotados && !checkProductStockAndSizes(product)) return false; // 👈 los agotados no tienen tallas ni ubicación que revisar

      const restrictive = activeTypes.filter((t) => t !== 'Nuevo');
      if (restrictive.length === 0) return true;
      return matchesTypes(product, restrictive);
    });

    if (usingFullCatalog) {
      if (activeTypes.includes('Nuevo')) {
        filtered.sort((a, b) => String(b._id || '').localeCompare(String(a._id || '')));
      } else {
        filtered.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
      }
    }

    return filtered;
  }, [allProductsForCounts, products, usingFullCatalog, searchTerm, activeTypes, filterSizes, storeView, canEdit, isSuperUser, puedeVerInventario, soloOcultos, soloAgotados]);

  const effectiveTotal = usingFullCatalog ? allMatchingProducts.length : total;
  const pages = Math.max(1, Math.ceil(effectiveTotal / limit));

  const filteredProducts = useMemo(() => {
    if (usingFullCatalog) {
      const start = (page - 1) * limit;
      return allMatchingProducts.slice(start, start + limit);
    }
    return allMatchingProducts;
  }, [usingFullCatalog, allMatchingProducts, page, limit]);

  return (
    <>
      <AnimatePresence>
        {showIntro && <WorldCupIntro onFinished={() => setShowIntro(false)} />}
      </AnimatePresence>

      {/* 🔥 FONDO BLANCO MINIMALISTA PREMIUM 🔥 */}
      <div 
        className={showIntro ? "hidden" : "flex flex-col min-h-screen text-black bg-white"}
      >

        {/* ================= MODALES GLOBALES ================= */}
        {showRegisterUserModal && <RegisterUserModal onClose={() => setShowRegisterUserModal(false)} />}
        {showUserListModal && <UserListModal open={showUserListModal} onClose={() => setShowUserListModal(false)} currentUser={user} token={user?.token} />}
        <Medidas open={showMedidas} onClose={() => setShowMedidas(false)} currentType={activeTypes.find((t) => t !== 'Nuevo') || 'Todos'} />
        {showAddModal && (
          <AddProductModal
            user={user}
            tallaPorTipo={tallaPorTipo}
            onAdd={(newProduct) => {
              setProducts((prev) => [newProduct, ...prev]);
              setAllProductsForCounts((prev) => [newProduct, ...prev]);
              setShowAddModal(false);
              toast.success('Producto agregado correctamente');
              refreshCounts();
            }}
            onCancel={() => setShowAddModal(false)}
          />
        )}
        {showLogin && (
          <LoginModal
            isOpen={showLogin}
            onClose={() => setShowLogin(false)}
            onLoginSuccess={(userData) => {
              setUser(conPermisosTienda(userData));
              localStorage.setItem('user', JSON.stringify(userData));
              setShowLogin(false);
              toast.success('Bienvenido');
              if (!userData?.isSuperUser && userData?.roles?.includes('solo_sinpes')) navigate('/sinpes'); // 💸
            }}
            onRegisterClick={handleRegisterClick}
          />
        )}
        <ToastContainer />
        <Toaster position="top-center" reverseOrder={false} />

        {/* ================= HEADER GLOBAL ================= */}
        <TopBanner />
        {!anyModalOpen && (
          <Header
            onLoginClick={handleLoginClick}
            onLogout={handleLogout}
            onLogoClick={() => {
              setFilterType('');
              setSearchTerm('');
              setFilterSizes([]);
              setSoloOcultos(false);
              setSoloAgotados(false);
              setPage(1);
              navigate('/');
            }}
            user={user}
            isSuperUser={isSuperUser}
            setShowRegisterUserModal={setShowRegisterUserModal}
            setShowUserListModal={setShowUserListModal}
            setShowHistoryModal={() => navigate('/history')}
            canSeeHistory={canSeeHistory}
            filterType={filterType}
            setFilterType={(t) => { 
              if (t !== filterType) {
                setFilterType(t); 
                setLoading(true); 
                setPage(1); 
              }
            }}
          />
        )}

        {/* ================= SISTEMA DE RUTAS ================= */}
        <main className="flex-1 w-full relative">
          <Routes>
            <Route path="/history" element={soloSinpesFuera(<HistoryPage isSuperUser={isSuperUser} />)} />
            <Route path="/producto/:id" element={
              <ProductDetailWrapper 
                products={allProductsForCounts.length > 0 ? allProductsForCounts : products} 
                loadingProducts={loading && allProductsForCounts.length === 0} 
                onClose={handleProductClose} 
                onUpdate={handleProductUpdate} 
                user={user} 
                storeView={storeView} 
                canEdit={canEdit} 
                canDelete={canDelete} 
              />
            } />

            <Route path="/comisiones" element={soloSinpesFuera(<ComisionesPage isSuperUser={isSuperUser} user={user} />)} />
            <Route path="/guias" element={soloSinpesFuera(<GuiasPage isSuperUser={isSuperUser} user={user} />)} />
            <Route path="/tienda" element={soloSinpesFuera(<TiendaPage isSuperUser={isSuperUser} user={user} />)} />
            <Route path="/admin" element={soloSinpesFuera(<PedidosPage isSuperUser={isSuperUser} user={user} />)} />
            <Route path="/admin/pedidos" element={<Navigate to="/admin" replace />} />
            <Route path="/ventas-web" element={soloSinpesFuera(<VentasWebPage isSuperUser={isSuperUser} puedeVer={isSuperUser || esSoloUsuarioTienda} />)} />
            <Route path="/empaque" element={soloSinpesFuera(<EmpaquePage isSuperUser={isSuperUser} user={user} />)} />
            <Route path="/sinpes" element={<SinpesPage isSuperUser={isSuperUser} puedeVer={Boolean(user)} />} />
            <Route path="/checkout/resultado" element={<PagoResultado />} />
            <Route path="/ubicacion" element={<UbicacionPage />} />
            <Route path="/checkout" element={<CheckoutPage products={allProductsForCounts.length > 0 ? allProductsForCounts : products} />} />

            <Route path="/" element={
              <>
                {!loading && allProductsForCounts?.length > 0 && (
                <Cantidad products={allProductsForCounts} isSuperUser={isSuperUser} />
                )}

                {canAdd && !anyModalOpen && (
                <button
                    className="fab-add"
                    onClick={() => setShowAddModal(true)}
                    title="Añadir producto"
                    aria-label="Añadir producto"
                >
                    <FaPlus />
                </button>
                )}

                <Bienvenido onNavigate={(type, search = '') => {
                  setSearchTerm(search);
                  setFilterType(type);
                  setLoading(true);
                  setPage(1);

                  if (pageTopRef.current) {
                    pageTopRef.current.scrollIntoView({ behavior: 'smooth' });
                  } else {
                    const section = document.getElementById('products-section');
                    if (section) section.scrollIntoView({ behavior: 'smooth' });
                  }
                }} />

                {/* 📍 Cómo llegar a la tienda (debajo del Bienvenido) */}
                <ComoLlegarHome />

                {/* 🔥 VISTA DE INVENTARIO (Fondo claro blanco/negro/gris) 🔥 */}
                {puedeVerInventario && (
                <div className="w-full max-w-7xl mx-auto px-4 mt-6">
                    <div className="flex flex-col sm:flex-row items-center justify-center gap-3 bg-zinc-50 border border-zinc-200 p-4 rounded-2xl shadow-sm">
                    <span className="text-sm font-black text-zinc-800 uppercase tracking-tight mr-2">
                        Vista de Inventario:
                    </span>
                    <div className="flex gap-2 flex-wrap justify-center">
                        <button
                        onClick={() => { setStoreView('todos'); setLoading(true); setPage(1); }}
                        className={`px-4 py-2 rounded-xl text-sm font-bold transition-all border-2 ${
                            storeView === 'todos' 
                            ? 'bg-black text-white border-black shadow-md' 
                            : 'bg-white text-zinc-600 border-zinc-300 hover:border-black hover:text-black'
                        }`}
                        >
                        Todas
                        </button>
                        <button
                        onClick={() => { setStoreView('tienda'); setLoading(true); setPage(1); }}
                        className={`px-4 py-2 rounded-xl text-sm font-bold transition-all border-2 ${
                            storeView === 'tienda' 
                            ? 'bg-black text-white border-black shadow-md' 
                            : 'bg-white text-gray-600 border-gray-300 hover:border-black hover:text-black'
                        }`}
                        >
                        Tienda
                        </button>
                        <button
                        onClick={() => { setStoreView('bodega1'); setLoading(true); setPage(1); }}
                        className={`px-4 py-2 rounded-xl text-sm font-bold transition-all border-2 ${
                            storeView === 'bodega1' 
                            ? 'bg-black text-white border-black shadow-md' 
                            : 'bg-white text-gray-600 border-gray-300 hover:border-black hover:text-black'
                        }`}
                        >
                        Bodega 1
                        </button>
                        <button
                        onClick={() => { setStoreView('bodega2'); setLoading(true); setPage(1); }}
                        className={`px-4 py-2 rounded-xl text-sm font-bold transition-all border-2 ${
                            storeView === 'bodega2' 
                            ? 'bg-black text-white border-black shadow-md' 
                            : 'bg-white text-gray-600 border-gray-300 hover:border-black hover:text-black'
                        }`}
                        >
                        Bodega 2
                        </button>
                    </div>
                    </div>
                </div>
                )}

                <FilterBar
                  searchTerm={searchTerm}
                  setSearchTerm={(val) => {
                    if (val !== searchTerm) {
                      setSearchTerm(val);
                      if (!usingFullCatalog) setLoading(true);
                      setPage(1);
                    }
                  }}
                  filterType={filterType}
                  setFilterType={(t) => { 
                    if (t !== filterType) {
                      setFilterType(t); 
                      if (!usingFullCatalog) setLoading(true); 
                      setPage(1); 
                    }
                  }}
                  filterSizes={filterSizes}
                  setFilterSizes={(sizes) => { 
                    setFilterSizes(sizes); 
                    if (!usingFullCatalog) setLoading(true); 
                    setPage(1); 
                  }}
                  onOpenMedidas={() => setShowMedidas(true)}
                  esSuperAdmin={isSuperUser}
                  soloOcultos={soloOcultos}
                  setSoloOcultos={(val) => {
                    setSoloOcultos(val);
                    setPage(1);
                  }}
                  soloAgotados={soloAgotados}
                  setSoloAgotados={(val) => {
                    setSoloAgotados(val);
                    setPage(1);
                  }}
                />

                {/* La guía de tallas ahora se abre desde el botón "Guía de tallas" del FilterBar */}
                <div className="mb-6 sm:mb-8" />

                <div ref={pageTopRef} />

                {/* max-w-7xl (1280px); en desktop grande .catalogo-wrap lo abre a 1440px para las 5 columnas */}
                <div className="catalogo-wrap w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
                  {/* 🖥️ 5 por fila solo en desktop (xl ≥1280px); móvil sigue en 2 */}
                  <div id="products-section" className="grid grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-2 sm:gap-6">
                  {loading && !usingFullCatalog ? (
                    // Tantos esqueletos como productos por página: la altura no se encoge al cambiar de página
                    Array.from({ length: limit }).map((_, i) => (
                      <div key={i} className="flex flex-col gap-3 w-full animate-pulse bg-white p-3 rounded-2xl border border-gray-200 shadow-sm">
                        <div className="w-full bg-gray-200 rounded-xl" style={{ paddingTop: '115%' }}></div>
                        <div className="w-3/4 h-5 bg-gray-200 rounded-full mt-2"></div>
                        <div className="w-1/2 h-5 bg-gray-200 rounded-full"></div>
                      </div>
                    ))
                  ) : filteredProducts.length > 0 ? (
                      filteredProducts.map((product, index) => (
                      <ProductCard
                          key={getPid(product)}
                          product={product}
                          index={index}
                          onClick={() => handleProductClick(product)}
                          user={user}
                      />
                      ))
                  ) : (
                      <div className="col-span-full empty-state">
                      <span className="empty-state-icon" aria-hidden="true">⚽</span>
                      <p className="empty-state-title">Sin resultados</p>
                      <p className="empty-state-text">
                      {filterSizes.length > 0
                          ? `No tenemos disponibles en talla ${filterSizes.join(', ')} por ahora en esta vista.`
                          : storeView !== 'todos'
                          ? `No hay inventario disponible para la tienda seleccionada.`
                          : 'No tenemos productos disponibles en este momento.'}
                      </p>
                      {(searchTerm || filterType || filterSizes.length > 0) && (
                        <button
                          type="button"
                          className="empty-state-btn"
                          onClick={() => { setSearchTerm(''); setFilterType(''); setFilterSizes([]); setPage(1); }}
                        >
                          Ver todo el catálogo
                        </button>
                      )}
                      </div>
                  )}
                  </div>
                </div>

                {/* === PAGINACIÓN BLANCO Y NEGRO === */}
                {pages > 1 && !(loading && !usingFullCatalog) && (
                  <nav className="pg" aria-label="Paginación">
                    <div className="pg-row">
                      <button
                        type="button"
                        onClick={() => goToPage(Math.max(1, page - 1))}
                        disabled={page === 1}
                        className="pg-btn pg-btn--arrow"
                        aria-label="Página anterior"
                      >
                        <FaChevronLeft />
                      </button>

                      {(() => {
                        const nums = buildPages(page, pages);
                        return nums.map((n, i) => {
                          const prev = nums[i - 1];
                          const showDots = i > 0 && n - prev > 1;
                          const isCurrent = n === page;
                          return (
                            <span key={n} className="pg-group">
                              {showDots && <span className="pg-dots">…</span>}
                              <button
                                type="button"
                                onClick={() => goToPage(n)}
                                className={`pg-btn ${isCurrent ? 'is-current' : ''}`}
                                aria-current={isCurrent ? 'page' : undefined}
                              >
                                {n}
                              </button>
                            </span>
                          );
                        });
                      })()}

                      <button
                        type="button"
                        onClick={() => goToPage(Math.min(pages, page + 1))}
                        disabled={page === pages}
                        className="pg-btn pg-btn--arrow"
                        aria-label="Página siguiente"
                      >
                        <FaChevronRight />
                      </button>
                    </div>
                    <span className="pg-info">Página {page} de {pages} · {effectiveTotal} productos</span>
                  </nav>
                )}
                {/* ======================= */}
              </>
            } />
          </Routes>
        </main>

        <Footer />
        {/* 🛒 Panel del carrito (stock y precio en vivo del catálogo) */}
        <CartDrawer products={allProductsForCounts.length > 0 ? allProductsForCounts : products} />
        {/* ⚠️ Camisetas de mis empaques que no se encontraron (con botón para cambiarlas por otra) */}
        {user && !soloSinpes && <NoEncontradasBurbuja user={user} products={allProductsForCounts /* 👈 solo el catálogo completo: `products` es una página y el buscador de "Cambiar por otra" no encontraba */} />}
        {/* El WhatsApp para clientes no se muestra en las páginas de administración */}
        {!anyModalOpen && !['/tienda', '/comisiones', '/guias', '/history', '/admin', '/checkout', '/checkout/resultado', '/ventas-web', '/sinpes', '/empaque'].includes(location.pathname) && <FloatingWhatsapp />}

      </div>
    </>
  );
}

export default function AppWrapper() {
  return (
    <Router>
      <CartProvider>
        <MainApp />
      </CartProvider>
    </Router>
  );
}