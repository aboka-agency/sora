FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY index.html login.js development.html development.js admin.html data-catalogue.html reports.html bi.html /usr/share/nginx/html/
EXPOSE 80