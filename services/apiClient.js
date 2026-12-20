// src/services/apiClient.js
import axios from 'axios';

const API_URL = import.meta.env.VITE_API_BASE_URL.replace(/\/$/, "");

const apiClient = axios.create({
    baseURL: API_URL,
    timeout: 15000,
    headers: { 'Content-Type': 'application/json' }
});

// 1. Automatically inject Bearer JWT (matches authMiddleware.js)
apiClient.interceptors.request.use(
    (config) => {
        const token = localStorage.getItem('adminToken');
        if (token) {
            config.headers.Authorization = `Bearer ${token}`;
        }
        return config;
    },
    (error) => Promise.reject(error)
);

// 2. Global Error Handling for 401 (Expired JWT), 403 (RBAC), and 429 (Rate Limit)
apiClient.interceptors.response.use(
    (response) => response,
    (error) => {
        const status = error.response?.status;

        if (status === 401) {
            localStorage.clear();
            window.dispatchEvent(new CustomEvent('api-toast', { detail: 'SESSION EXPIRED. PLEASE LOG IN AGAIN.' }));
            window.location.replace('/admin/login');
        } else if (status === 403) {
            window.dispatchEvent(new CustomEvent('api-toast', { detail: 'ACCESS DENIED: INSUFFICIENT PERMISSIONS.' }));
        } else if (status === 429) {
            const msg = error.response?.data?.message || error.response?.data?.msg || 'RATE LIMIT REACHED. PLEASE SLOW DOWN.';
            window.dispatchEvent(new CustomEvent('api-toast', { detail: msg.toUpperCase() }));
        }

        return Promise.reject(error);
    }
);

export default apiClient;