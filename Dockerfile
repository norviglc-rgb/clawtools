FROM node:24-alpine
WORKDIR /app
COPY --chown=node:node src/ ./src/
USER node
ENTRYPOINT ["node", "src/cli.mjs"]
CMD ["help"]
