FROM denoland/deno:2.9.8
WORKDIR /app
COPY . .
RUN deno task build
ENV HOST=0.0.0.0
EXPOSE 8000
CMD ["deno", "task", "serve"]
